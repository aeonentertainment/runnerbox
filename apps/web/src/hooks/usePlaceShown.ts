import { useReviewResultsSetUp } from "./useReviewResultsSetUp.ts";
import { useServerCapabilities } from "./useServerCapabilities.ts";

// Whether the bars and the palette offer a page: one that needs reviews only on a server that has
// them, and Review results unless it's sure to have nothing, since `/insights` then opens Speed and
// cost and its name would lead somewhere else.
export function usePlaceShown() {
  const { reviews } = useServerCapabilities();
  const results = useReviewResultsSetUp(false);
  return (place: { readonly to: string; readonly reviews: boolean }) => (reviews || !place.reviews) && !(place.to === "/insights" && results === "no");
}
