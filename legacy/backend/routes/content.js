import { Router } from "express";
import { requireAuth, requireRole } from "../middleware/auth.js";
import {
  createMaterial,
  createCategory,
  deleteCategory,
  listCategories,
  listMaterials,
  archiveStatusHandler,
  updateMaterial,
  updateMaterialStatus,
  deleteMaterial,
  downloadMediaHandler,
  createMediaUpload,
} from "../controllers/content.js";

const router = Router();
const contentManagers = [requireAuth, requireRole("admin", "site_admin", "manager")];
const contentCreators = [requireAuth, requireRole("admin", "site_admin", "manager", "SHEIKH")];

router.get("/categories", listCategories);
router.post("/categories", ...contentCreators, createCategory);
router.delete("/categories/:id", ...contentManagers, deleteCategory);
router.get("/materials", listMaterials);
router.get("/download", downloadMediaHandler);
router.post("/media-upload", requireAuth, requireRole("admin", "site_admin", "manager"), createMediaUpload);
router.post("/internal/archive-status", archiveStatusHandler);
router.post("/materials", ...contentCreators, createMaterial);
router.put("/materials/:id", ...contentManagers, updateMaterial);
router.patch("/materials/:id/status", requireAuth, requireRole("admin", "site_admin", "manager", "SHEIKH"), updateMaterialStatus);
router.delete("/materials/:id", ...contentManagers, deleteMaterial);

export default router;
