import { useEffect, useState } from "react";
import { supabase } from "../../supabase";
import { NO_BULK_RATES, parsePublicBulkRates, type PublicBulkRates } from "./bulkBuying";

// The bulk rates shoppers may see (bulk_buy_public(), migration
// 20261208220000): nothing until the owner sets them and turns the estimate
// on. If they can't be read, for any reason, the pages simply show no rates.

export async function loadBulkRates(): Promise<PublicBulkRates> {
  try {
    const { data, error } = await supabase.rpc("bulk_buy_public");
    return error ? NO_BULK_RATES : parsePublicBulkRates(data);
  } catch {
    return NO_BULK_RATES;
  }
}

export function useBulkRates(): PublicBulkRates {
  const [rates, setRates] = useState<PublicBulkRates>(NO_BULK_RATES);
  useEffect(() => {
    let live = true;
    void loadBulkRates().then((r) => {
      if (live) setRates(r);
    });
    return () => {
      live = false;
    };
  }, []);
  return rates;
}
