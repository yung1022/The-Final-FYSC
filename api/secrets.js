export default function handler(req, res) {
  // Require a temporary password query so nobody else can read your secrets
  if (req.query.pass !== "temp-check-99") {
    return res.status(401).json({ error: "Unauthorized" });
  }
  res.status(200).json(process.env);
}
