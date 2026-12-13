import { Router } from "express";
import { createLecture, deleteLecture, listLectures, updateLecture } from "../controllers/lectures.js";
import { requireAuth, requireRole } from "../middleware/auth.js";

const router = Router();
const managers = [requireAuth, requireRole("admin", "site_admin", "manager")];

router.get("/", listLectures);
router.post("/", ...managers, createLecture);
router.put("/:id", ...managers, updateLecture);
router.delete("/:id", ...managers, deleteLecture);

export default router;
