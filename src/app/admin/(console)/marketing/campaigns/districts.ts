import { DISTRICTS, DIVISIONS } from "@/lib/bd-geo";

export const districtGroups = DIVISIONS.map((division) => ({
  division,
  options: DISTRICTS.filter((d) => d.division === division).map((d) => ({ code: d.code, name: d.name })),
}));
