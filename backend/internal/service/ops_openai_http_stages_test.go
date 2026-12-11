//go:build unit

package service

import (
	"errors"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestOpenAIHTTPStagesFirstBodyReadWins(t *testing.T) {
	m := &OpenAIHTTPStages{}
	first := m.BeginBodyRead()
	require.False(t, first.IsZero())
	m.FinishBodyRead(first, 40<<10, nil)
	firstDuration := m.request[OpenAIStageBodyRead]
	require.Equal(t, openAIHTTPBodyMedium, m.labels.size)

	cachedRead := m.BeginBodyRead()
	require.True(t, cachedRead.IsZero())
	m.FinishBodyRead(cachedRead, 2, nil)
	require.Equal(t, firstDuration, m.request[OpenAIStageBodyRead])
	require.Equal(t, openAIHTTPBodyMedium, m.labels.size)
}

func TestOpenAIHTTPStagesSettlementObservesOnlyRecordUsageReturn(t *testing.T) {
	m := &OpenAIHTTPStages{
		metrics: &openAIHTTPStageCollector{},
		labels:  openAIHTTPStageLabels{ingress: openAIHTTPChat, wire: openAIWireChatHTTP, mode: openAIHTTPModeStream, size: openAIHTTPBodySmall},
	}
	succeeded := m.BeginSettlement()
	failed := m.BeginSettlement()
	_ = m.BeginSettlement() // omitted callback, e.g. when not admitted to the queue
	require.Empty(t, m.metrics.snapshot().Series)

	m.labels.wire = openAIWireResponsesHTTP // workers retain the label from enqueue
	succeeded.Finish(nil)
	failed.Finish(errors.New("fixture settlement failure"))
	series := m.metrics.snapshot().Series
	require.Len(t, series, 2)
	for _, row := range series {
		require.Equal(t, "chat_http", row.UpstreamProtocol)
		require.Equal(t, "settlement", row.Stage)
		require.EqualValues(t, 1, row.Count)
	}
	require.Equal(t, "success", series[0].Outcome)
	require.Equal(t, "failure", series[1].Outcome)
}
