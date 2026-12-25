// The providers a review can run on: those with a review strategy.
const REVIEW_DRIVERS: ReadonlyArray<string> = ["claude", "local"];
export const canReview = (driver: string) => REVIEW_DRIVERS.includes(driver);
