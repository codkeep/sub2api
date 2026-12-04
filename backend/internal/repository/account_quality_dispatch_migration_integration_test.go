//go:build integration

package repository

import (
	"context"
	"testing"

	dbmigrations "github.com/Wei-Shaw/sub2api/migrations"
	"github.com/stretchr/testify/require"
)

func TestMigration265AccountQualityDispatchDefaults(t *testing.T) {
	ctx := context.Background()
	migration, err := dbmigrations.FS.ReadFile("265_account_quality_conservative_concurrency.sql")
	require.NoError(t, err)

	for _, tc := range []struct {
		name   string
		before [3]int // revision, total concurrency, per-task concurrency
		after  [3]int
	}{
		{"untouched v0.2.57 defaults", [3]int{1, 8, 4}, [3]int{2, 2, 2}},
		{"explicitly saved 8/4", [3]int{2, 8, 4}, [3]int{2, 8, 4}},
		{"different saved capacity", [3]int{5, 12, 6}, [3]int{5, 12, 6}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tx := testTx(t)
			_, err := tx.ExecContext(ctx, `ALTER TABLE account_quality_dispatch_settings
				ALTER COLUMN total_concurrency SET DEFAULT 8,
				ALTER COLUMN task_concurrency SET DEFAULT 4`)
			require.NoError(t, err)
			_, err = tx.ExecContext(ctx, `UPDATE account_quality_dispatch_settings
				SET revision=$1,total_concurrency=$2,task_concurrency=$3 WHERE id=1`, tc.before[0], tc.before[1], tc.before[2])
			require.NoError(t, err)
			_, err = tx.ExecContext(ctx, string(migration))
			require.NoError(t, err)

			var actual [3]int
			err = tx.QueryRowContext(ctx, `SELECT revision,total_concurrency,task_concurrency
				FROM account_quality_dispatch_settings WHERE id=1`).Scan(&actual[0], &actual[1], &actual[2])
			require.NoError(t, err)
			require.Equal(t, tc.after, actual)

			_, err = tx.ExecContext(ctx, `DELETE FROM account_quality_dispatch_settings WHERE id=1`)
			require.NoError(t, err)
			err = tx.QueryRowContext(ctx, `INSERT INTO account_quality_dispatch_settings(id) VALUES (1)
				RETURNING revision,total_concurrency,task_concurrency`).Scan(&actual[0], &actual[1], &actual[2])
			require.NoError(t, err)
			require.Equal(t, [3]int{1, 2, 2}, actual)
		})
	}
}
