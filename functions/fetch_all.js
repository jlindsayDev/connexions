import { insertPuzzles, puzzleIterator } from "../src/lib/api";

export const onRequestOptions = async (_context) => {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Max-Age": "86400",
    },
  });
};

export const onRequestGet = async (context) => {
  const startDate = new Date(2023, 5, 12); // "2023-06-12"
  let count = 0;

  let response;
  try {
    for await (const puzzle of puzzleIterator(startDate)) {
      await insertPuzzles(context.env.DB, [puzzle]);
      ++count;
    }
    response = Response.json({ message: `inserted ${count} puzzles` });
  } catch (e) {
    response = Response.json(
      {
        message: `inserted ${count} puzzles before error`,
        error: e.message,
      },
      { status: 401 },
    );
  }
  response.headers.set("Access-Control-Allow-Origin", "*");
  response.headers.set("Access-Control-Max-Age", "86400");
  return response;
};
