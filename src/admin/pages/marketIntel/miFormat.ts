import { formatCents } from "../../utils/format";
import { formatPriceDate } from "../../utils/priceWatch";

// Formatting shared by the Market Intelligence pages.

export const money = (cents: number | null | undefined) => (cents == null ? "—" : formatCents(cents));
export const day = (iso: string | null | undefined) => (iso ? formatPriceDate(iso) : "—");
