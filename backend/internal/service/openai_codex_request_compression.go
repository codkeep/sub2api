package service

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"

	infraerrors "github.com/Wei-Shaw/sub2api/internal/pkg/errors"
	"github.com/klauspost/compress/zstd"
)

// codexRequestContentEncoding is the encoding the official Codex client uses
// for Responses request bodies sent to the ChatGPT Codex backend.
const codexRequestContentEncoding = "zstd"

const (
	codexRequestCompressionMinBody = 32 << 10
	codexRequestCompressionMaxBody = 4 << 20
	codexRequestCompressionWorkers = 2
)

// Don't queue generation behind the optional encoder. Together with the body
// cap, this limits concurrent *encoding inputs* to 8 MiB (not total HTTP memory).
var codexRequestCompressionSlots = make(chan struct{}, codexRequestCompressionWorkers)

var codexRequestZstdEncoder = sync.OnceValues(func() (*zstd.Encoder, error) {
	return zstd.NewWriter(nil,
		zstd.WithEncoderLevel(zstd.SpeedDefault),
		zstd.WithEncoderConcurrency(codexRequestCompressionWorkers),
	)
})

// Keep legacy malformed values disabled at runtime, but reject new writes with
// a string/number/null where the account option requires a JSON boolean.
func validateCodexRequestCompressionExtra(extra map[string]any) error {
	value, exists := extra[codexRequestCompressionExtraKey]
	if !exists {
		return nil
	}
	if _, ok := value.(bool); !ok {
		return infraerrors.BadRequest("CODEX_REQUEST_COMPRESSION_INVALID", codexRequestCompressionExtraKey+" must be a boolean")
	}
	return nil
}

// codexResponsesEndpoint is the parsed form of chatgptCodexURL.
var codexResponsesEndpoint = sync.OnceValue(func() *url.URL {
	parsed, err := url.Parse(chatgptCodexURL)
	if err != nil {
		panic(fmt.Sprintf("invalid chatgptCodexURL %q: %v", chatgptCodexURL, err))
	}
	return parsed
})

// isCodexResponsesUpstreamRequest reports whether req targets the ChatGPT Codex
// Responses endpoint itself. Sub-paths such as /compact are left unchanged.
func isCodexResponsesUpstreamRequest(req *http.Request) bool {
	if req == nil || req.URL == nil || req.Method != http.MethodPost {
		return false
	}
	endpoint := codexResponsesEndpoint()
	return strings.EqualFold(req.URL.Scheme, endpoint.Scheme) &&
		strings.EqualFold(req.URL.Host, endpoint.Host) &&
		strings.TrimSuffix(req.URL.Path, "/") == endpoint.Path
}

// applyCodexRequestCompression compresses the final body of an upstream request
// to the ChatGPT Codex Responses endpoint with zstd when the account enables it,
// as the official Codex client does when signed in with ChatGPT. It must run
// after every step that reads or rewrites the request body. Requests that
// already carry a Content-Encoding, have no body, or target other endpoints are
// left unchanged.
func applyCodexRequestCompression(req *http.Request, account *Account) error {
	if !account.IsCodexRequestCompressionEnabled() || !isCodexResponsesUpstreamRequest(req) {
		return nil
	}
	if req.GetBody == nil || req.ContentLength < codexRequestCompressionMinBody || req.ContentLength > codexRequestCompressionMaxBody ||
		strings.TrimSpace(req.Header.Get("Content-Encoding")) != "" || req.Context().Err() != nil {
		return nil
	}
	select {
	case codexRequestCompressionSlots <- struct{}{}:
		defer func() { <-codexRequestCompressionSlots }()
	default:
		return nil
	}

	bodyReader, err := req.GetBody()
	if err != nil || bodyReader == nil {
		return nil // Optimization only. The original body has not been read.
	}
	defer bodyReader.Close()
	body := make([]byte, int(req.ContentLength))
	if _, err := io.ReadFull(bodyReader, body); err != nil {
		return nil
	}
	var trailing [1]byte
	if _, err := io.ReadFull(bodyReader, trailing[:]); err != io.EOF || req.Context().Err() != nil {
		return nil // Don't replace a request with a truncated copy.
	}

	encoder, err := codexRequestZstdEncoder()
	if err != nil {
		return fmt.Errorf("create zstd encoder: %w", err)
	}
	compressed := encoder.EncodeAll(body, make([]byte, 0, 16<<10))
	// Compression must materially reduce egress bytes. On a miss preserve the
	// original Body, GetBody, ContentLength, and headers.
	if len(body)-len(compressed) < len(body)/8 || req.Context().Err() != nil {
		return nil
	}

	if req.Body != nil {
		_ = req.Body.Close()
	}
	req.Body = io.NopCloser(bytes.NewReader(compressed))
	req.GetBody = func() (io.ReadCloser, error) {
		return io.NopCloser(bytes.NewReader(compressed)), nil
	}
	req.ContentLength = int64(len(compressed))
	req.Header.Del("Content-Length")
	req.Header.Set("Content-Encoding", codexRequestContentEncoding)
	return nil
}
