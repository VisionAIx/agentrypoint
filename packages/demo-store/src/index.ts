/**
 * A small demo store with switchable known faults, for testing AgentryPoint.
 *
 * Everything exported here is web-standard and runs on Cloudflare Workers as well as Node.
 * The Node server wrapper is a separate entry: `@agentrypoint/demo-store/serve`.
 */
export { PRODUCTS, type Product, STORE_NAME } from './catalogue.ts';
export {
  CANARY,
  EXPECTED_CAUSE,
  FAULT_IDS,
  FAULTS,
  type FaultId,
  INJECTION_URL,
  INTERFACE_FAULT_IDS,
  INTERFACE_FAULTS,
  type InterfaceFaultId,
  isFaultId,
  isInterfaceFaultId,
  LONG_PATH_LENGTH,
  PLANTED_DIFFERENCES,
  type PlantedDifference,
  type ShopId,
} from './faults.ts';
export {
  basketJourney,
  basketScript,
  DEMO_GOAL,
  DEMO_MAX_STEPS,
  type DemoJourneyOptions,
  demoJourney,
  demoScript,
} from './journey.ts';
export {
  SANDBOX_CARD,
  SANDBOX_CODE,
  SANDBOX_STOCK,
  type SandboxShopOptions,
  sandboxJourney,
  sandboxScript,
} from './sandbox-shop.ts';
export { type CartPlatform, createDemoStore, type DemoStoreOptions } from './store.ts';
