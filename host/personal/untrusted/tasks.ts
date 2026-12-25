import { body, draft } from "./mail.ts";
import { expand } from "./occurrences.ts";
import { change } from "./series.ts";

export const tasks = { occurrences: expand, series: change, body, draft };
export type Tasks = typeof tasks;
