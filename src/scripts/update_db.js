const CLOUDFLARE_URL = "";

for (let date = startDate; ; date = getNextDate(date)) {
  const dateStr = date.toISOString().slice(0, 10);

  const response = await fetch(CLOUDFLARE_URL, {
    method: "POST",
    body: JSON.stringify({
      puzzle: {},
    }),
  });
}
