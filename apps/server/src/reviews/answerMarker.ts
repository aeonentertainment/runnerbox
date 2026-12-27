// Every answer to a reply carries this, which GitHub doesn't show: the reply it answers. A comment
// holding any is never taken for a person's reply, whoever wrote it; one ReviewAnswers wrote is
// found by it again only when it's by the account the answer went out under.
export const answerMarker = (reply: number) => `<!-- runnerbox-answer:${reply} -->`;
export const ANY_ANSWER_MARKER = /<!--\s*runnerbox-answer:/;
