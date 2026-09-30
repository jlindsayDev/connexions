import { fetchOrInsertPuzzle } from "../../src/lib/api";

export const onRequestOptions = async (_context) => {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS, POST",
      "Access-Control-Max-Age": "86400",
    },
  });
};

export const onRequestGet = async (context) => {
  const { date } = context.params;

  let response;
  try {
    const puzzleResponse = await fetchOrInsertPuzzle(context.env.DB, date);
    response = Response.json(puzzleResponse[0]);
  } catch (e) {
    response = Response.json(
      {
        message: `Failed to get date ${date}`,
        error: e.message,
      },
      { status: 400 },
    );
  }
  response.headers.set("Access-Control-Allow-Origin", "*");
  response.headers.set("Access-Control-Max-Age", "86400");
  return response;
};

export const onRequestPost = async (context) => {
  const response = await context.next();
  response.headers.set("Access-Control-Allow-Origin", "*");
  response.headers.set("Access-Control-Max-Age", "86400");
  return response;
};
