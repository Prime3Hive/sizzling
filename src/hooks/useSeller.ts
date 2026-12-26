import { useQuery } from '@tanstack/react-query';
import { DEFAULT_SELLER, loadSeller, type SellerDetails } from '@/lib/company';

/**
 * The seller's details for invoices: the company profile when it is set up,
 * else the details saved on this device, else the defaults. Pass `given` to
 * skip the lookup (the public invoice page gets them with the invoice).
 */
export function useSeller(given?: SellerDetails): SellerDetails {
  const { data } = useQuery({
    queryKey: ['company-profile'],
    queryFn: loadSeller,
    staleTime: 10 * 60_000,
    enabled: !given,
  });
  return given ?? data ?? DEFAULT_SELLER;
}
