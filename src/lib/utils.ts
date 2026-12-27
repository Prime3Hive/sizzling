import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** "1 day", "2 days", "1 person", "3 people". */
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
