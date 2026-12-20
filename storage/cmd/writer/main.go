package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/abhimanyu840/Zenvora/storage/writer"
	"github.com/twmb/franz-go/pkg/kgo"
	"google.golang.org/protobuf/proto"
)

const (
	maxBatchRecords = 50
	pollWindow      = 1 * time.Second
)

func main() {
	queueBackend := strings.ToLower(strings.TrimSpace(envOrDefault("QUEUE_BACKEND", "kafka")))
	if queueBackend == "lite" || queueBackend == "none" {
		log.Printf("storage writer disabled for QUEUE_BACKEND=%s (gateway LiteSink writes directly to ClickHouse)", queueBackend)
		return
	}

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()

	brokersEnv := envOrDefault("ZENVORA_KAFKA_BROKERS", "127.0.0.1:9092")
	topicsEnv := envOrDefault("ZENVORA_KAFKA_TOPICS", os.Getenv("ZENVORA_KAFKA_TOPIC"))
	if topicsEnv == "" {
		topicsEnv = "zenvora.metrics.v1,zenvora.logs.v1,zenvora.events.v1,zenvora.traces.v1"
		if strings.EqualFold(envOrDefault("ZENVORA_FLOWS_ENABLED", "false"), "true") {
			topicsEnv += ",zenvora.flows.v1"
		}
	}
	var topics []string
	for _, t := range strings.Split(topicsEnv, ",") {
		if trimmed := strings.TrimSpace(t); trimmed != "" {
			topics = append(topics, trimmed)
		}
	}
	group := envOrDefault("ZENVORA_KAFKA_GROUP", "zenvora-writer-v1")
	chDSN := envOrDefault("ZENVORA_CH_DSN", "clickhouse://default:dev_ch_pw@127.0.0.1:9000/zenvora")

	conn, err := writer.OpenClickHouse(ctx, chDSN)
	if err != nil {
		log.Fatalf("connect ClickHouse: %v", err)
	}
	defer conn.Close()

	bw := writer.NewBatchWriter(writer.NewClickHouseInserter(conn))
	fw := writer.NewFlowsWriter(writer.NewClickHouseFlowInserter(conn))
	tw := writer.NewTracesWriter(writer.NewClickHouseTraceInserter(conn))
	var flowArchiver *writer.FlowsColdArchiver
	if s3Endpoint := strings.TrimSpace(os.Getenv("ZENVORA_SEAWEEDFS_ENDPOINT")); s3Endpoint != "" {
		uploader := &writer.HTTPObjectUploader{Endpoint: s3Endpoint}
		flowArchiver = writer.NewFlowsColdArchiver(uploader, envOrDefault("ZENVORA_FLOWS_COLD_BUCKET", "zenvora-flows-cold"), writer.DefaultMaxFlowArchiveBufferBytes)
	}

	brokers := strings.Split(brokersEnv, ",")
	client, err := kgo.NewClient(
		kgo.SeedBrokers(brokers...),
		kgo.ConsumerGroup(group),
		kgo.ConsumeTopics(topics...),
		kgo.DisableAutoCommit(),
	)
	if err != nil {
		log.Fatalf("create Kafka consumer: %v", err)
	}
	defer client.Close()

	log.Printf("storage writer started (brokers=%s topics=%v group=%s)", brokersEnv, topics, group)

	wMetrics := newWriterMetrics()
	healthAddr := envOrDefault("ZENVORA_WRITER_HEALTH_LISTEN", ":8083")
	var healthSrv *http.Server
	if !strings.EqualFold(healthAddr, "off") {
		healthMux := buildWriterHealthMux(func() (bool, string) {
			if conn == nil || client == nil {
				return false, queueBackend
			}
			pingCtx, pingCancel := context.WithTimeout(ctx, 2*time.Second)
			defer pingCancel()
			if err := conn.Ping(pingCtx); err != nil {
				return false, queueBackend
			}
			return true, queueBackend
		}, wMetrics)
		healthSrv = &http.Server{
			Addr:              healthAddr,
			Handler:           healthMux,
			ReadHeaderTimeout: 10 * time.Second,
		}
		go func() {
			log.Printf("storage writer health/metrics HTTP listening on %s", healthSrv.Addr)
			if err := healthSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				log.Printf("storage writer health/metrics HTTP error: %v", err)
			}
		}()
		defer func() {
			shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
			_ = healthSrv.Shutdown(shutdownCtx)
			shutdownCancel()
		}()
	}

	for {
		if ctx.Err() != nil {
			log.Printf("storage writer shutting down")
			return
		}

		pollCtx, pollCancel := context.WithTimeout(ctx, pollWindow)
		fetches := client.PollRecords(pollCtx, maxBatchRecords)
		pollCancel()

		if fetches.IsClientClosed() {
			return
		}
		if errs := fetches.Errors(); len(errs) > 0 {
			for _, fe := range errs {
				if fe.Err == context.DeadlineExceeded || fe.Err == context.Canceled {
					continue
				}
				wMetrics.IncKafkaFetchError()
				log.Printf("kafka fetch error topic=%s partition=%d: %v", fe.Topic, fe.Partition, fe.Err)
			}
		}

		var envs []*ingestv1.Envelope
		var flows []writer.FlowRecord
		var spans []writer.SpanRecord
		fetches.EachRecord(func(rec *kgo.Record) {
			if rec.Topic == "zenvora.flows.v1" {
				var fr writer.FlowRecord
				if err := json.Unmarshal(rec.Value, &fr); err != nil {
					log.Printf("skip malformed flow record offset=%d: %v", rec.Offset, err)
					return
				}
				flows = append(flows, fr)
				return
			}
			if rec.Topic == "zenvora.traces.v1" {
				var sr writer.SpanRecord
				if err := json.Unmarshal(rec.Value, &sr); err != nil {
					log.Printf("skip malformed trace record offset=%d: %v", rec.Offset, err)
					return
				}
				spans = append(spans, sr)
				return
			}
			var env ingestv1.Envelope
			if err := proto.Unmarshal(rec.Value, &env); err != nil {
				log.Printf("skip malformed protobuf record offset=%d: %v", rec.Offset, err)
				return
			}
			envs = append(envs, &env)
		})

		if len(envs) == 0 && len(flows) == 0 && len(spans) == 0 {
			continue
		}

		// Use a bounded shutdown context if ctx was canceled so in-flight batches drain cleanly.
		writeCtx := ctx
		var shutdownCancel context.CancelFunc
		if ctx.Err() != nil {
			writeCtx, shutdownCancel = context.WithTimeout(context.Background(), 10*time.Second)
		}

		var inserted int
		var writeErr error
		backoff := 250 * time.Millisecond
		for attempt := 0; attempt < 5; attempt++ {
			if len(envs) > 0 {
				inserted, writeErr = bw.WriteEnvelopes(writeCtx, envs)
			} else {
				writeErr = nil
			}
			if writeErr == nil && len(flows) > 0 {
				writeErr = fw.WriteFlows(writeCtx, flows)
			}
			if writeErr == nil && len(spans) > 0 {
				writeErr = tw.WriteSpans(writeCtx, spans)
			}
			if writeErr == nil {
				break
			}
			wMetrics.IncInsertError()
			log.Printf("ClickHouse write attempt %d failed (offsets not committed): %v", attempt+1, writeErr)
			select {
			case <-writeCtx.Done():
				break
			case <-time.After(backoff):
				if backoff < 2*time.Second {
					backoff *= 2
				}
			}
			if writeCtx.Err() != nil {
				break
			}
		}
		if writeErr != nil {
			if shutdownCancel != nil {
				shutdownCancel()
			}
			log.Printf("ClickHouse write failed after retries (exiting without committing offsets): %v", writeErr)
			return
		}

		if flowArchiver != nil && len(flows) > 0 {
			if err := flowArchiver.ArchiveFlows(writeCtx, flows); err != nil {
				log.Printf("cold archive flows failed (non-fatal): %v", err)
			}
		}
		if err := client.CommitUncommittedOffsets(writeCtx); err != nil {
			if shutdownCancel != nil {
				shutdownCancel()
			}
			log.Printf("commit Kafka offsets failed: %v", err)
			continue
		}
		if shutdownCancel != nil {
			shutdownCancel()
		}
		wMetrics.RecordBatchWritten(inserted + len(flows) + len(spans))
		log.Printf("flushed %d records from %d envelopes to ClickHouse", inserted, len(envs))
	}
}

func envOrDefault(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}
