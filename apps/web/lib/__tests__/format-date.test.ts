import { expect, it } from "vitest";
import { formatDate } from "../format-date";

it.each([
  ["2025-12-03", "03/12/2025"], ["2025-12-03T10:00:00.000Z", "03/12/2025"],
  ["03/12/2025", "03/12/2025"], ["", ""], ["soon", "soon"],
])("shows %s as %s", (value, shown) => expect(formatDate(value)).toBe(shown));
