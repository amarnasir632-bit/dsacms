import { getPool } from "../config/database.js";

function lectureFields(body = {}) {
  const lectureDate = String(body.lecture_date || "").trim();
  const lectureTime = String(body.lecture_time || "").trim();
  const title = String(body.title || "").trim();
  const mosque = String(body.mosque || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(lectureDate) || Number.isNaN(Date.parse(`${lectureDate}T00:00:00Z`)) ||
      new Date(`${lectureDate}T00:00:00Z`).toISOString().slice(0, 10) !== lectureDate ||
      !lectureTime || lectureTime.length > 80 || !title || title.length > 300 || !mosque || mosque.length > 300) {
    return null;
  }
  return [lectureDate, lectureTime, title, mosque];
}

export async function listLectures(_req, res, next) {
  try {
    const { rows } = await getPool().query(
      "SELECT id, lecture_date, lecture_time, title, mosque FROM lectures ORDER BY lecture_date, lecture_time, id"
    );
    res.json(rows);
  } catch (error) { next(error); }
}

export async function createLecture(req, res, next) {
  try {
    const fields = lectureFields(req.body);
    if (!fields) { res.status(400).json({ error: "A valid date, time, title and mosque are required." }); return; }
    const { rows } = await getPool().query(
      `INSERT INTO lectures (lecture_date, lecture_time, title, mosque)
       VALUES ($1, $2, $3, $4)
       RETURNING id, lecture_date, lecture_time, title, mosque`, fields
    );
    res.status(201).json(rows[0]);
  } catch (error) { next(error); }
}

export async function updateLecture(req, res, next) {
  try {
    const fields = lectureFields(req.body);
    if (!fields) { res.status(400).json({ error: "A valid date, time, title and mosque are required." }); return; }
    const { rows } = await getPool().query(
      `UPDATE lectures SET lecture_date = $1, lecture_time = $2, title = $3, mosque = $4, updated_at = NOW()
       WHERE id = $5 RETURNING id, lecture_date, lecture_time, title, mosque`, [...fields, req.params.id]
    );
    if (!rows.length) { res.status(404).json({ error: "Lecture not found." }); return; }
    res.json(rows[0]);
  } catch (error) { next(error); }
}

export async function deleteLecture(req, res, next) {
  try {
    const { rowCount } = await getPool().query("DELETE FROM lectures WHERE id = $1", [req.params.id]);
    if (!rowCount) { res.status(404).json({ error: "Lecture not found." }); return; }
    res.status(204).end();
  } catch (error) { next(error); }
}
