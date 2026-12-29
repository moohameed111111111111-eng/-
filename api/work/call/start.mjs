export const config = { maxDuration: 30 };

export function POST(req, res) {
  res.status(200).json({ sessionId: 'call_1', members: [] });
}
