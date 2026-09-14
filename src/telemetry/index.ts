/**
 * Telemetry: live console rendering, run metrics, OpenTelemetry GenAI span export,
 * Markdown run reports and trajectory export (neutral + Harbor ATIF).
 * All sinks are zero-dependency and never throw into the agent loop.
 */
export { consoleSink, type ConsoleSinkOptions } from './console.ts';
export { MetricsCollector, metricsFromEvents, type MetricsCollectorOptions, type MetricsSnapshot, type SessionMetrics, type ToolMetrics, type TokenTotals } from './metrics.ts';
export {
  GenAiSpanBuilder,
  SpanKind,
  StatusCode,
  attrs,
  genAiSpans,
  inferProviderName,
  msToUnixNano,
  otelSink,
  otlpHttpExporter,
  otlpTraceRequest,
  otlpTracesUrl,
  toAnyValue,
  type AnyValue,
  type GenAiSpanOptions,
  type KeyValue,
  type OtelSpan,
  type OtelSpanEvent,
  type OtlpExporterStats,
  type OtlpHttpExporterOptions,
  type OtlpTraceRequest,
  type ResourceOptions,
  type SpanExporter,
} from './otel.ts';
export { renderRunReport, type RunReportOptions } from './report.ts';
export { exportATIF, exportTrajectory, trajectoryJson, type AtifOptions, type AtifStep, type AtifToolCall, type AtifTrajectory, type Trajectory, type TrajectoryOptions, type TrajectoryStep } from './trajectory.ts';
export { cacheHitRate, fmtMs, fmtPct, fmtTokens, fmtUsd, mdTable, promptTokens, quantile, readEvents, summarizeLatency, type LatencySummary } from './util.ts';
