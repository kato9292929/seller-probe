import { handleQuest } from "./quest/api.js";
export const GET = (req: Request) => handleQuest(req);
export const POST = (req: Request) => handleQuest(req);
export const OPTIONS = (req: Request) => handleQuest(req);
