-- Migration 0001: Initial clean-start schema for Connexions
-- Tables: Daily Connections (puzzles, categories, cards), multi-game bonus/daily cache (bonus_puzzles),
-- and Connections Bot statistics (connections_bot_summaries, connections_bot_branches).

CREATE TABLE IF NOT EXISTS puzzles (
    id INTEGER PRIMARY KEY,
    print_date TEXT UNIQUE NOT NULL,
    source_id INTEGER UNIQUE,
    difficulty INTEGER,
    author TEXT
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS puzzles_by_print_date ON puzzles (print_date);
CREATE INDEX IF NOT EXISTS puzzles_by_author ON puzzles (author);

CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY,
    puzzle_id INTEGER NOT NULL,
    difficulty INTEGER NOT NULL,
    title TEXT NOT NULL,
    hint_card_id INTEGER UNIQUE,
    FOREIGN KEY (puzzle_id) REFERENCES puzzles(id) ON DELETE CASCADE,
    FOREIGN KEY (hint_card_id) REFERENCES cards(id) ON DELETE CASCADE
) STRICT;

CREATE INDEX IF NOT EXISTS categories_by_puzzle_id ON categories (puzzle_id);

CREATE TABLE IF NOT EXISTS cards (
    id INTEGER PRIMARY KEY,
    category_id INTEGER NOT NULL,
    position INTEGER NOT NULL,
    content TEXT NOT NULL,
    FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
) STRICT;

CREATE INDEX IF NOT EXISTS cards_by_category_id ON cards (category_id);

CREATE TABLE IF NOT EXISTS bonus_puzzles (
    id INTEGER PRIMARY KEY,
    game TEXT NOT NULL,
    print_date TEXT NOT NULL,
    slug TEXT NOT NULL,
    payload TEXT NOT NULL,
    UNIQUE (game, print_date)
) STRICT;

CREATE TABLE IF NOT EXISTS connections_bot_summaries (
    print_date TEXT PRIMARY KEY,
    total_players INTEGER NOT NULL DEFAULT 0,
    complete_count INTEGER NOT NULL DEFAULT 0,
    incomplete_count INTEGER NOT NULL DEFAULT 0,
    success_count INTEGER NOT NULL DEFAULT 0,
    failure_count INTEGER NOT NULL DEFAULT 0,
    win_rate REAL NOT NULL DEFAULT 0,
    average_mistakes REAL NOT NULL DEFAULT 0,
    average_categories REAL NOT NULL DEFAULT 0,
    illogical_guesses REAL NOT NULL DEFAULT 0,
    yellow_percentile INTEGER,
    green_percentile INTEGER,
    blue_percentile INTEGER,
    purple_percentile INTEGER,
    win_percentile INTEGER,
    mistakes_json TEXT NOT NULL,
    categories_json TEXT NOT NULL,
    categories_found_json TEXT NOT NULL,
    mistaken_guesses_json TEXT NOT NULL,
    metadata_json TEXT,
    raw_summary_json TEXT NOT NULL,
    branches_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS connections_bot_summaries_by_win_rate
    ON connections_bot_summaries (win_rate);
CREATE INDEX IF NOT EXISTS connections_bot_summaries_by_avg_mistakes
    ON connections_bot_summaries (average_mistakes);

CREATE TABLE IF NOT EXISTS connections_bot_branches (
    print_date TEXT NOT NULL,
    guess_num INTEGER NOT NULL,
    solved_key TEXT NOT NULL,
    row_count INTEGER NOT NULL,
    rows_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (print_date, guess_num, solved_key),
    FOREIGN KEY (print_date) REFERENCES connections_bot_summaries(print_date) ON DELETE CASCADE
) STRICT;

CREATE INDEX IF NOT EXISTS connections_bot_branches_by_date
    ON connections_bot_branches (print_date);
