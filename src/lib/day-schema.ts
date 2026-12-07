import { z } from "zod";
import { isCalendarDay } from "./calendar-day";

/** A required "YYYY-MM-DD" form value. */
export const requiredDay = (message = "Choose a date") => z.string().trim().min(1, message).refine(isCalendarDay, "Enter a valid date");

/** An optional "YYYY-MM-DD" form value; blank stays "". */
export const optionalDay = () =>
  z
    .string()
    .trim()
    .optional()
    .default("")
    .refine((v) => v === "" || isCalendarDay(v), "Enter a valid date");
