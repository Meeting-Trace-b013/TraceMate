export function parseTcpPort(value: string): number | undefined {
  if (!/^\d+$/.test(value)) return undefined;

  const port = Number(value);
  return port >= 1 && port <= 65_535 ? port : undefined;
}

export {
  clockDriftPpm,
  clockSampleFromExchange,
  driftAllowanceMs,
  estimateServerTime,
  isRoundTripOutlier,
  lowestRoundTrip,
  outlierMinimumHistory,
  outlierRttFactor,
  outlierRttSlackMs,
  serverTimeResolutionMs,
  thinClockSamples,
  type ClockEstimate,
  type ClockSample,
} from './clock.js';
export {
  defaultFlacBlockSize,
  encodeFlac,
  flacBitsPerSample,
  flacCrc16,
  flacCrc8,
  type FlacEncodeOptions,
} from './flac.js';
