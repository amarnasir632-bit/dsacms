import { Router } from "express";
import {
  createContactRequest,
  getSheikhContactRequest,
  listSheikhContactRequests,
  registerSheikhPushToken,
  unregisterSheikhPushToken,
  updateSheikhContactRequestStatus,
} from "../controllers/contact-requests.js";
import { requireAuth, requireRole } from "../middleware/auth.js";

const router = Router();
const sheikhOnly = [requireAuth, requireRole("SHEIKH")];

router.post("/", createContactRequest);
router.get("/sheikh", ...sheikhOnly, listSheikhContactRequests);
router.get("/sheikh/:id", ...sheikhOnly, getSheikhContactRequest);
router.patch("/sheikh/:id/status", ...sheikhOnly, updateSheikhContactRequestStatus);
router.post("/sheikh/push-token", ...sheikhOnly, registerSheikhPushToken);
router.delete("/sheikh/push-token", ...sheikhOnly, unregisterSheikhPushToken);

export default router;
