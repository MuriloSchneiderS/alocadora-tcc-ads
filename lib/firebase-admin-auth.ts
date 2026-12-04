import "server-only";

import { getAuth } from "firebase-admin/auth";
import { getAdminFirestore } from "@/lib/firebase-admin";

export function getAdminAuth(expectedProjectId?: string) {
  getAdminFirestore(expectedProjectId);
  return getAuth();
}