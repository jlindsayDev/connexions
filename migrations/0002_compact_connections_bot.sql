-- Migration 0002: Compact Connections Bot storage into a single pre-calculated table.
-- Replaces raw connections_bot_summaries + connections_bot_branches (storing per-path TSV tuples
-- and duplicate raw_summary_json blobs) with connections_bot_reports storing only pre-calculated
-- summary metrics, top 5 mistakes, red-herring labels, and pruned per-state move aggregates.
--
-- Note: After applying this migration on a large remote D1 database, run VACUUM (or allow D1
-- automatic storage compaction) to reclaim pages freed by dropping the legacy tables.

CREATE TABLE IF NOT EXISTS connections_bot_reports (
    print_date TEXT PRIMARY KEY,
    win_rate REAL NOT NULL DEFAULT 0,
    average_mistakes REAL NOT NULL DEFAULT 0,
    branches_count INTEGER NOT NULL DEFAULT 0,
    report_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS connections_bot_reports_by_win_rate
    ON connections_bot_reports (win_rate);
CREATE INDEX IF NOT EXISTS connections_bot_reports_by_avg_mistakes
    ON connections_bot_reports (average_mistakes);

WITH
  mistake_ranked AS (
    SELECT
      s.print_date,
      je.key AS pos_key,
      CAST(je.value AS INTEGER) AS cnt,
      ROW_NUMBER() OVER (
        PARTITION BY s.print_date
        ORDER BY CAST(je.value AS INTEGER) DESC, je.key ASC
      ) AS rn
    FROM connections_bot_summaries s,
         json_each(s.mistaken_guesses_json) je
  ),
  top_mistakes_by_date AS (
    SELECT
      print_date,
      json_group_object(pos_key, cnt) AS top_mistakes_json
    FROM mistake_ranked
    WHERE rn <= 5
    GROUP BY print_date
  ),
  branch_moves AS (
    SELECT
      b.print_date,
      b.guess_num,
      b.solved_key,
      CAST(json_extract(je.value, '$[1]') AS TEXT) AS code,
      SUM(CAST(json_extract(je.value, '$[2]') AS INTEGER)) AS players,
      SUM(CAST(json_extract(je.value, '$[3]') AS INTEGER)) AS wins
    FROM connections_bot_branches b,
         json_each(b.rows_json) je
    WHERE json_extract(je.value, '$[1]') IS NOT NULL
    GROUP BY b.print_date, b.guess_num, b.solved_key, code
  ),
  branch_ranked AS (
    SELECT
      print_date,
      guess_num,
      solved_key,
      code,
      players,
      wins,
      SUM(players) OVER (PARTITION BY print_date, guess_num, solved_key) AS total_players,
      ROW_NUMBER() OVER (
        PARTITION BY print_date, guess_num, solved_key
        ORDER BY players DESC, code ASC
      ) AS rn
    FROM branch_moves
  ),
  branch_pruned AS (
    SELECT
      print_date,
      guess_num,
      solved_key,
      code,
      players,
      wins,
      total_players,
      rn
    FROM branch_ranked
    WHERE rn <= 25
      AND (
        rn <= 5
        OR (total_players > 0 AND CAST(players AS REAL) / total_players >= 0.0025)
      )
  ),
  branch_objects AS (
    SELECT
      print_date,
      guess_num || ':' || solved_key AS state_key,
      json_object(
        't', MAX(total_players),
        'm', json_group_array(json_array(code, players, wins) ORDER BY rn ASC)
      ) AS branch_json
    FROM branch_pruned
    GROUP BY print_date, guess_num, solved_key
  ),
  branches_by_date AS (
    SELECT
      print_date,
      COUNT(*) AS branches_count,
      json_group_object(state_key, json(branch_json)) AS branches_json
    FROM branch_objects
    GROUP BY print_date
  )
INSERT OR REPLACE INTO connections_bot_reports (
    print_date,
    win_rate,
    average_mistakes,
    branches_count,
    report_json,
    updated_at
)
SELECT
    s.print_date,
    s.win_rate,
    s.average_mistakes,
    COALESCE(bd.branches_count, 0),
    json_object(
      'totalPlayers', s.total_players,
      'completeCount', s.complete_count,
      'incompleteCount', s.incomplete_count,
      'successCount', s.success_count,
      'failureCount', s.failure_count,
      'winRate', s.win_rate,
      'averageMistakes', s.average_mistakes,
      'averageCategories', s.average_categories,
      'illogicalGuesses', s.illogical_guesses,
      'categoryPercentiles', json_object(
        'yellow', s.yellow_percentile,
        'green', s.green_percentile,
        'blue', s.blue_percentile,
        'purple', s.purple_percentile,
        'win', s.win_percentile
      ),
      'mistakes', json(s.mistakes_json),
      'categories', json(s.categories_json),
      'categoriesFound', json(s.categories_found_json),
      'topMistakes', json(COALESCE(tm.top_mistakes_json, '{}')),
      'redHerringLabels', json(
        COALESCE(
          CASE
            WHEN s.metadata_json IS NOT NULL
              AND json_type(s.metadata_json, '$.guesses') = 'object'
            THEN json_extract(s.metadata_json, '$.guesses')
          END,
          '{}'
        )
      ),
      'branches', json(COALESCE(bd.branches_json, '{}'))
    ),
    s.updated_at
FROM connections_bot_summaries s
LEFT JOIN top_mistakes_by_date tm ON tm.print_date = s.print_date
LEFT JOIN branches_by_date bd ON bd.print_date = s.print_date;

DROP TABLE IF EXISTS connections_bot_branches;
DROP TABLE IF EXISTS connections_bot_summaries;
