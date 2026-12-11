//go:build unit

package routes

import (
	"fmt"
	"strings"
	"testing"

	"github.com/Wei-Shaw/sub2api/internal/pkg/requestmodel"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// BenchmarkOpenAIChatFieldsIngressScan isolates conflict scanning and the
// n/stop check, without body reads, routing, or network I/O.
func BenchmarkOpenAIChatFieldsIngressScan(b *testing.B) {
	for _, size := range []int{512, 512 << 10, 2 << 20} {
		for _, fixture := range []struct {
			name, tail string
			native     bool
		}{
			{name: "omitted"},
			{name: "present", tail: `,"n":2,"stop":["END"]`, native: true},
		} {
			body := []byte(`{"model":"gpt-4o","messages":[{"role":"user","content":"` + strings.Repeat("a", size) + `"}]` + fixture.tail + `}`)
			for _, mode := range []string{"conflict_only", "conflict_plus_parse", "reused_scan"} {
				b.Run(fmt.Sprintf("%s_%d/%s", fixture.name, size, mode), func(b *testing.B) {
					b.ReportAllocs()
					for b.Loop() {
						if mode == "reused_scan" {
							field, conflict, hasChatFields := requestmodel.ConflictingFieldAndChatFields("application/json", body)
							if conflict || hasChatFields != fixture.native {
								b.Fatalf("unexpected conflict or Chat field hint: %s, %t, %t", field, conflict, hasChatFields)
							}
							if !hasChatFields {
								continue
							}
						} else {
							if field, conflict := requestmodel.ConflictingField("application/json", body); conflict {
								b.Fatalf("unexpected conflict at %s", field)
							}
							if mode == "conflict_only" {
								continue
							}
						}
						fields, err := service.ParseOpenAIChatFields(body)
						if err != nil || fields.RequiresNativeProtocol() != fixture.native {
							b.Fatalf("unexpected parsed Chat fields: %+v, %v", fields, err)
						}
					}
				})
			}
		}
	}
}
