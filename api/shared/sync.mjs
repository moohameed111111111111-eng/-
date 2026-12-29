export const config = { maxDuration: 30 };

export function POST(req, res) {
  res.status(200).json({ changed: false });
}
