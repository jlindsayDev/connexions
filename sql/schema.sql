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

CREATE TABLE IF NOT EXISTS cards (
    id INTEGER PRIMARY KEY,
    category_id INTEGER NOT NULL,
    position INTEGER NOT NULL,
    content TEXT NOT NULL,
    FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE IF NOT EXISTS bonus_puzzles (
    id INTEGER PRIMARY KEY,
    game TEXT NOT NULL,
    print_date TEXT NOT NULL,
    slug TEXT NOT NULL,
    payload TEXT NOT NULL,
    UNIQUE (game, print_date)
) STRICT;

