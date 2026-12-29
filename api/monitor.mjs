export const config = { maxDuration: 30 };

export function GET(req, res) {
  res.status(200).json({ members: [], providers: [] });
}
