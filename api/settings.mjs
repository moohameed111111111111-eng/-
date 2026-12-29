export const config = { maxDuration: 30 };

let settings = { language: 'ar', theme: 'dark' };

export function GET(req, res) {
  res.status(200).json(settings);
}

export function PUT(req, res) {
  settings = { ...settings, ...(req.body || {}) };
  res.status(200).json(settings);
}
