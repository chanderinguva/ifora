"""Opt-in local OpenTelemetry request spans. No auto-instrumentation or remote exporter.

Only fixed span/resource names and trusted route templates, bounded methods and numeric
HTTP status are attached. Do not propagate request headers, bodies, exceptions or baggage.
"""

from contextlib import contextmanager
import logging

import structlog


def _local_exporter():
    from opentelemetry.sdk.trace.export import SpanExporter, SpanExportResult

    # Uvicorn's default root level may suppress INFO. A dedicated opt-in local
    # logger with its own stderr handler makes trace records observable without
    # changing other application log levels or sending data to a remote sink.
    logger_name = __name__ + ".local"
    sink = logging.getLogger(logger_name)
    if not sink.handlers:
        sink.addHandler(logging.StreamHandler())
    sink.setLevel(logging.INFO)
    sink.propagate = False

    class LocalExporter(SpanExporter):
        def export(self, spans):
            logger = structlog.get_logger(logger_name)
            for span in spans:
                # Deliberately do not serialize arbitrary span data or exception events.
                attributes = span.attributes or {}
                logger.info("request.trace",
                            trace_id=f"{span.context.trace_id:032x}",
                            route=attributes.get("http.route"),
                            method=attributes.get("http.request.method"),
                            status_code=attributes.get("http.response.status_code"),
                            duration_ms=(span.end_time - span.start_time) / 1_000_000)
            return SpanExportResult.SUCCESS

        def shutdown(self):
            pass

    return LocalExporter()


class RequestTracing:
    def __init__(self, enabled, exporter=None):
        self.tracer = None
        self.provider = None
        if enabled:
            from opentelemetry.sdk.resources import Resource
            from opentelemetry.sdk.trace import TracerProvider
            from opentelemetry.sdk.trace.export import SimpleSpanProcessor

            # No environment/resource autodetection, no OTLP configuration and no global tracing provider.
            provider = TracerProvider(resource=Resource({"service.name": "ifora-api"}), shutdown_on_exit=False)
            provider.add_span_processor(SimpleSpanProcessor(exporter if exporter is not None else _local_exporter()))
            self.provider = provider
            self.tracer = provider.get_tracer("ifora.request")

    @contextmanager
    def span(self):
        if self.tracer is None:
            yield None
            return
        from opentelemetry.context import Context
        from opentelemetry.trace import SpanKind

        with self.tracer.start_as_current_span("ifora.http.request", context=Context(), kind=SpanKind.SERVER,
                                               record_exception=False, set_status_on_exception=False) as span:
            trace_id = f"{span.get_span_context().trace_id:032x}"
            with structlog.contextvars.bound_contextvars(trace_id=trace_id):
                yield span
