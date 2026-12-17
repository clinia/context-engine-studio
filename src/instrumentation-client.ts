import { initialize } from "@/lib/faro/faro";

// Browser monitoring must never break the page.
initialize().catch(() => {});
