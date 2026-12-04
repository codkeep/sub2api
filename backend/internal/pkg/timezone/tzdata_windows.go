package timezone

// Windows deployments may have neither an IANA zone database nor a Go
// installation. Keep IANA names (including the default Asia/Shanghai) usable
// in standalone Windows binaries without changing Linux packaging.
import _ "time/tzdata"
