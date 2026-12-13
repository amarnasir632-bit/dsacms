import { Router } from "express";
import { changeOwnPassword, createUser, deleteUser, listUsers, login, updateUser } from "../controllers/auth.js";
import { requireAuth, requireRole } from "../middleware/auth.js";

const router = Router();
const adminOnly = [requireAuth, requireRole("admin", "site_admin")];
router.get("/users", ...adminOnly, listUsers);
router.post("/login", login);
router.post("/change-password", requireAuth, changeOwnPassword);
router.post("/users", ...adminOnly, createUser);
router.patch("/users/:id", ...adminOnly, updateUser);
router.delete("/users/:id", ...adminOnly, deleteUser);

export default router;
