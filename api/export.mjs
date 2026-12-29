export const config = { maxDuration: 30 };

export function GET(req, res) {
  res.status(200).json({ app: 'AI Council', version: '2.0.0', data: {} });
}
