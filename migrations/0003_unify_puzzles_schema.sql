-- Migration 0003: Unify all game puzzle storage into a single natural-key table (`game_puzzles`)
-- and eliminate all auto-increment surrogate IDs from D1.
--
-- Before: puzzles + categories + cards (Daily Connections only, 3 auto-increment tables) +
--         bonus_puzzles (auto-increment id, duplicating Daily Connections + storing all other games) +
--         connections_bot_reports.
-- After:  game_puzzles (PRIMARY KEY (game, print_date)) +
--         connections_bot_reports (PRIMARY KEY (print_date)).
--
-- All Daily and Weekly Connections payloads are normalized to the exact same ID-free JSON shape:
-- { printDate, sourceId, author, categories: [{ difficulty, title, cards: [{ position, content }] }] }

CREATE TABLE IF NOT EXISTS game_puzzles (
    game TEXT NOT NULL,
    print_date TEXT NOT NULL,
    slug TEXT NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (game, print_date)
) STRICT;

-- 1. Migrate non-Connections games directly from bonus_puzzles.
INSERT OR REPLACE INTO game_puzzles (game, print_date, slug, payload)
SELECT game, print_date, slug, payload
FROM bonus_puzzles
WHERE game NOT IN ('connections', 'connections-3x3');

-- 2. Migrate Connections and Connections 3x3 rows from bonus_puzzles, stripping legacy surrogate IDs.
WITH
  cat_cards AS (
    SELECT
      bp.game,
      bp.print_date,
      CAST(cat.key AS INTEGER) AS cat_idx,
      CAST(json_extract(cat.value, '$.difficulty') AS INTEGER) AS difficulty,
      CAST(json_extract(cat.value, '$.title') AS TEXT) AS title,
      json_group_array(
        json_object(
          'position', CAST(json_extract(card.value, '$.position') AS INTEGER),
          'content', CAST(json_extract(card.value, '$.content') AS TEXT)
        )
        ORDER BY CAST(card.key AS INTEGER) ASC
      ) AS cards_json
    FROM bonus_puzzles bp,
         json_each(bp.payload, '$.categories') cat,
         json_each(cat.value, '$.cards') card
    WHERE bp.game IN ('connections', 'connections-3x3')
    GROUP BY bp.game, bp.print_date, cat_idx, difficulty, title
  ),
  puzzle_cats AS (
    SELECT
      game,
      print_date,
      json_group_array(
        json_object(
          'difficulty', difficulty,
          'title', title,
          'cards', json(cards_json)
        )
        ORDER BY difficulty ASC, cat_idx ASC
      ) AS categories_json
    FROM cat_cards
    GROUP BY game, print_date
  )
INSERT OR REPLACE INTO game_puzzles (game, print_date, slug, payload)
SELECT
  bp.game,
  bp.print_date,
  bp.slug,
  json_object(
    'printDate', COALESCE(json_extract(bp.payload, '$.printDate'), bp.print_date),
    'sourceId', COALESCE(CAST(json_extract(bp.payload, '$.sourceId') AS INTEGER), 0),
    'author', COALESCE(CAST(json_extract(bp.payload, '$.author') AS TEXT), ''),
    'categories', json(pc.categories_json)
  )
FROM bonus_puzzles bp
JOIN puzzle_cats pc
  ON pc.game = bp.game AND pc.print_date = bp.print_date
WHERE bp.game IN ('connections', 'connections-3x3');

-- 3. Backfill any Daily Connections rows present only in legacy relational tables (puzzles/categories/cards).
WITH
  rel_cat_cards AS (
    SELECT
      p.id AS puzzle_id,
      c.difficulty,
      c.title,
      json_group_array(
        json_object(
          'position', k.position,
          'content', k.content
        )
        ORDER BY k.id ASC
      ) AS cards_json
    FROM puzzles p
    JOIN categories c ON c.puzzle_id = p.id
    JOIN cards k ON k.category_id = c.id
    GROUP BY p.id, c.id, c.difficulty, c.title
  ),
  rel_puzzle_cats AS (
    SELECT
      puzzle_id,
      json_group_array(
        json_object(
          'difficulty', difficulty,
          'title', title,
          'cards', json(cards_json)
        )
        ORDER BY difficulty ASC
      ) AS categories_json
    FROM rel_cat_cards
    GROUP BY puzzle_id
  )
INSERT OR IGNORE INTO game_puzzles (game, print_date, slug, payload)
SELECT
  'connections',
  p.print_date,
  CAST(COALESCE(p.source_id, 0) AS TEXT),
  json_object(
    'printDate', p.print_date,
    'sourceId', COALESCE(p.source_id, 0),
    'author', COALESCE(p.author, ''),
    'categories', json(rpc.categories_json)
  )
FROM puzzles p
JOIN rel_puzzle_cats rpc ON rpc.puzzle_id = p.id;

-- 4. Drop legacy auto-increment tables.
DROP TABLE IF EXISTS cards;
DROP TABLE IF EXISTS categories;
DROP TABLE IF EXISTS puzzles;
DROP TABLE IF EXISTS bonus_puzzles;
