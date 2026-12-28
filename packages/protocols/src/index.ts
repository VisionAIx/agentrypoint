/**
 * Reads, without a browser, what a store offers an AI assistant: what its robots.txt asks of each
 * named agent, what its product data says, and which commerce protocols it serves.
 */
export {
  type Answer,
  type Ask,
  type AskInit,
  type AskOptions,
  askFailure,
  guardedAsk,
  REQUEST_BUDGET,
  REQUEST_TIMEOUT_MS,
} from './ask.ts';
export {
  checkProtocols,
  MOST_REDIRECTS,
  type ProtocolOptions,
  type ProtocolReport,
  ROW_IDS,
  ROW_TITLES,
  type Row,
  type RowId,
  type RowStatus,
} from './check.ts';
export { type Comparison, compareFacts, type Difference, type DifferenceCode } from './compare.ts';
export { type Offer, type ProductFacts, SOURCE_NAMES, type Source } from './facts.ts';
export { type PageProduct, readPageProduct } from './page.ts';
export { parseRobots, type Robots, type RobotsVerdict, robotsVerdict } from './robots.ts';
export { readUcpProfile, type UcpProfile, type UcpProfileRead } from './ucp.ts';
