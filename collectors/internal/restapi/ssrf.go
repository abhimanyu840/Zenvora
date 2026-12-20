package restapi

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	DefaultRequestTimeout   = 15 * time.Second
	DefaultMaxResponseBytes = 16 << 20 // 16 MiB
	DefaultMaxRedirects     = 5
)

var (
	// ErrSSRFBlocked is returned when a target URL or redirect violates SSRF policy.
	ErrSSRFBlocked = errors.New("ssrf policy blocked request")
)

// SSRFPolicy governs connect-time URL, DNS, IP, and redirect checks.
type SSRFPolicy struct {
	AllowPrivate         bool
	AllowHTTP            bool
	AllowLoopbackForTest bool
	Timeout              time.Duration
	MaxResponseBytes     int64
	MaxRedirects         int
	RootCAs              *x509.CertPool
	// [HUMAN REVIEW] Optional mTLS client certificate presented to targets requiring mutual TLS.
	ClientCert *tls.Certificate
	Resolver   *net.Resolver
}

func (p SSRFPolicy) normalized() SSRFPolicy {
	if p.Timeout <= 0 {
		p.Timeout = DefaultRequestTimeout
	}
	if p.MaxResponseBytes <= 0 {
		p.MaxResponseBytes = DefaultMaxResponseBytes
	}
	if p.MaxRedirects <= 0 {
		p.MaxRedirects = DefaultMaxRedirects
	}
	if p.Resolver == nil {
		p.Resolver = net.DefaultResolver
	}
	return p
}

// ValidateAndResolveURL verifies URL scheme and resolves DNS, rejecting disallowed IPs.
func ValidateAndResolveURL(ctx context.Context, rawURL string, policy SSRFPolicy) (*url.URL, []net.IP, error) {
	p := policy.normalized()
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return nil, nil, fmt.Errorf("%w: invalid url: %v", ErrSSRFBlocked, err)
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "https" && !(p.AllowHTTP && scheme == "http") {
		return nil, nil, fmt.Errorf("%w: disallowed scheme %q", ErrSSRFBlocked, u.Scheme)
	}
	host := u.Hostname()
	if host == "" {
		return nil, nil, fmt.Errorf("%w: missing host", ErrSSRFBlocked)
	}

	if literalIP := net.ParseIP(host); literalIP != nil {
		if err := checkIPAllowed(literalIP, p); err != nil {
			return nil, nil, err
		}
		return u, []net.IP{literalIP}, nil
	}

	addrs, err := p.Resolver.LookupIPAddr(ctx, host)
	if err != nil {
		return nil, nil, fmt.Errorf("%w: dns lookup failed for %q: %v", ErrSSRFBlocked, host, err)
	}
	if len(addrs) == 0 {
		return nil, nil, fmt.Errorf("%w: no dns records for %q", ErrSSRFBlocked, host)
	}

	ips := make([]net.IP, 0, len(addrs))
	for _, a := range addrs {
		if err := checkIPAllowed(a.IP, p); err != nil {
			return nil, nil, err
		}
		ips = append(ips, a.IP)
	}
	return u, ips, nil
}

func checkIPAllowed(ip net.IP, p SSRFPolicy) error {
	if ip == nil {
		return fmt.Errorf("%w: nil ip", ErrSSRFBlocked)
	}
	if v4 := ip.To4(); v4 != nil {
		ip = v4
	}
	if ip.IsLoopback() {
		if p.AllowLoopbackForTest {
			return nil
		}
		return fmt.Errorf("%w: loopback IP %s blocked", ErrSSRFBlocked, ip.String())
	}
	if ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() {
		return fmt.Errorf("%w: link-local/multicast/unspecified IP %s blocked", ErrSSRFBlocked, ip.String())
	}
	if ip.IsPrivate() && !p.AllowPrivate {
		return fmt.Errorf("%w: private IP %s blocked", ErrSSRFBlocked, ip.String())
	}
	return nil
}

// NewSSRFClient builds an http.Client with connect-time DNS pinning and redirect re-validation.
func NewSSRFClient(policy SSRFPolicy) *http.Client {
	p := policy.normalized()
	dialer := &net.Dialer{
		Timeout:   p.Timeout,
		KeepAlive: 30 * time.Second,
	}

	tlsCfg := &tls.Config{
		MinVersion: tls.VersionTLS12,
		RootCAs:    p.RootCAs,
	}
	// [HUMAN REVIEW] Attach optional client certificate for mTLS without relaxing MinVersion or RootCAs.
	if p.ClientCert != nil {
		tlsCfg.Certificates = []tls.Certificate{*p.ClientCert}
	}

	transport := &http.Transport{
		ForceAttemptHTTP2: true,
		TLSClientConfig:   tlsCfg,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, fmt.Errorf("%w: invalid dial addr %q: %v", ErrSSRFBlocked, addr, err)
			}
			var ips []net.IP
			if literal := net.ParseIP(host); literal != nil {
				if err := checkIPAllowed(literal, p); err != nil {
					return nil, err
				}
				ips = []net.IP{literal}
			} else {
				addrs, err := p.Resolver.LookupIPAddr(ctx, host)
				if err != nil {
					return nil, fmt.Errorf("%w: dial dns lookup %q: %v", ErrSSRFBlocked, host, err)
				}
				if len(addrs) == 0 {
					return nil, fmt.Errorf("%w: no dns records for %q", ErrSSRFBlocked, host)
				}
				for _, a := range addrs {
					if err := checkIPAllowed(a.IP, p); err != nil {
						return nil, err
					}
					ips = append(ips, a.IP)
				}
			}
			// Dial the validated IP directly to prevent DNS rebinding (TOCTOU).
			var lastErr error
			for _, ip := range ips {
				conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
				if err == nil {
					return conn, nil
				}
				lastErr = err
			}
			return nil, lastErr
		},
	}

	return &http.Client{
		Timeout:   p.Timeout,
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= p.MaxRedirects {
				return fmt.Errorf("%w: stopped after %d redirects", ErrSSRFBlocked, p.MaxRedirects)
			}
			if _, _, err := ValidateAndResolveURL(req.Context(), req.URL.String(), p); err != nil {
				return err
			}
			return nil
		},
	}
}
