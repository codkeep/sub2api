package service

import (
	"context"
	"sync/atomic"
	"time"

	"golang.org/x/sync/singleflight"
)

// Only the gateway uses these immutable snapshots. Admin reads and catalog
// edits still read storage directly; an edit must not start from a stale copy.
type modelSkillReadCache[T any] struct {
	state atomic.Pointer[modelSkillCacheState[T]]
}

type modelSkillCacheState[T any] struct {
	entry   atomic.Pointer[modelSkillSnapshot[T]]
	refresh singleflight.Group
}

type modelSkillSnapshot[T any] struct {
	value   T
	expires time.Time
}

func (c *modelSkillReadCache[T]) get(ctx context.Context, load func(context.Context) (T, error)) (T, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	state := c.state.Load()
	if state == nil {
		c.state.CompareAndSwap(nil, &modelSkillCacheState[T]{})
		state = c.state.Load()
	}
	if entry := state.entry.Load(); entry != nil && time.Now().Before(entry.expires) {
		return entry.value, nil
	}
	done := state.refresh.DoChan("load", func() (any, error) {
		if entry := state.entry.Load(); entry != nil && time.Now().Before(entry.expires) {
			return entry, nil
		}
		dbCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		value, err := load(dbCtx)
		if err != nil {
			return nil, err
		}
		entry := &modelSkillSnapshot[T]{value: value, expires: time.Now().Add(30 * time.Second)}
		state.entry.Store(entry)
		return entry, nil
	})
	var zero T
	select {
	case <-ctx.Done():
		return zero, ctx.Err()
	case result := <-done:
		if result.Err != nil {
			return zero, result.Err
		}
		return result.Val.(*modelSkillSnapshot[T]).value, nil
	}
}

func (c *modelSkillReadCache[T]) invalidate() {
	// A refresh already in flight can only publish into the old generation.
	c.state.Store(&modelSkillCacheState[T]{})
}

func (s *SettingService) loadSkillCatalog(ctx context.Context) (map[string]ModelSkill, error) {
	skills, err := s.GetModelSkills(ctx)
	if err != nil {
		return nil, err
	}
	byID := make(map[string]ModelSkill, len(skills))
	for _, skill := range skills {
		byID[skill.ID] = skill
	}
	return byID, nil
}
