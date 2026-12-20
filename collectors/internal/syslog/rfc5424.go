package syslog

import (
	"bytes"
	"errors"
	"strconv"
	"strings"
	"time"
)

const (
	// DefaultMaxFrameBytes is the hard cap on a single syslog frame (64 KiB).
	DefaultMaxFrameBytes = 65536
)

// ErrFrameTooLarge is returned when a syslog frame exceeds MaxFrameBytes.
var ErrFrameTooLarge = errors.New("syslog: frame exceeds max bytes")

// ParsedMessage represents a parsed RFC 5424, RFC 3164, or raw syslog message.
type ParsedMessage struct {
	Priority       int
	Facility       int
	Severity       string
	Timestamp      time.Time
	Hostname       string
	AppName        string
	ProcID         string
	MsgID          string
	StructuredData string
	Message        string
	Format         string // "rfc5424" | "rfc3164" | "raw"
}

var severityNames = []string{
	"emergency",
	"alert",
	"critical",
	"error",
	"warning",
	"notice",
	"info",
	"debug",
}

func severityFromCode(code int) string {
	if code >= 0 && code < len(severityNames) {
		return severityNames[code]
	}
	return "info"
}

// Parse parses a raw syslog frame into a ParsedMessage, enforcing maxBytes.
func Parse(raw []byte, maxBytes int) (ParsedMessage, error) {
	if maxBytes <= 0 {
		maxBytes = DefaultMaxFrameBytes
	}
	if len(raw) > maxBytes {
		return ParsedMessage{}, ErrFrameTooLarge
	}

	line := strings.TrimRight(string(bytes.TrimSpace(raw)), "\r\n")
	if !strings.HasPrefix(line, "<") {
		return ParsedMessage{
			Severity:  "info",
			Timestamp: time.Now().UTC(),
			Message:   line,
			Format:    "raw",
		}, nil
	}

	closeIdx := strings.IndexByte(line, '>')
	if closeIdx <= 1 || closeIdx > 4 {
		return ParsedMessage{
			Severity:  "info",
			Timestamp: time.Now().UTC(),
			Message:   line,
			Format:    "raw",
		}, nil
	}

	pri, err := strconv.Atoi(line[1:closeIdx])
	if err != nil || pri < 0 || pri > 191 {
		return ParsedMessage{
			Severity:  "info",
			Timestamp: time.Now().UTC(),
			Message:   line,
			Format:    "raw",
		}, nil
	}

	rest := line[closeIdx+1:]
	facility := pri / 8
	sevCode := pri % 8
	sev := severityFromCode(sevCode)

	// RFC 5424 starts with version "1 "
	if strings.HasPrefix(rest, "1 ") {
		if msg, ok := parseRFC5424(rest[2:], pri, facility, sev); ok {
			return msg, nil
		}
	}

	// RFC 3164: "Mon dd hh:mm:ss HOST TAG: MSG"
	if msg, ok := parseRFC3164(rest, pri, facility, sev); ok {
		return msg, nil
	}

	return ParsedMessage{
		Priority:  pri,
		Facility:  facility,
		Severity:  sev,
		Timestamp: time.Now().UTC(),
		Message:   rest,
		Format:    "raw",
	}, nil
}

func parseRFC5424(rest string, pri, facility int, sev string) (ParsedMessage, bool) {
	// Fields: TIMESTAMP HOSTNAME APP-NAME PROCID MSGID SD [MSG]
	fields := strings.SplitN(rest, " ", 6)
	if len(fields) < 6 {
		return ParsedMessage{}, false
	}

	ts := time.Now().UTC()
	if fields[0] != "-" {
		if parsed, err := time.Parse(time.RFC3339Nano, fields[0]); err == nil {
			ts = parsed.UTC()
		} else if parsed, err := time.Parse(time.RFC3339, fields[0]); err == nil {
			ts = parsed.UTC()
		}
	}

	sdAndMsg := fields[5]
	sd := "-"
	msg := ""
	if strings.HasPrefix(sdAndMsg, "-") {
		sd = "-"
		if len(sdAndMsg) > 1 && sdAndMsg[1] == ' ' {
			msg = sdAndMsg[2:]
		}
	} else if strings.HasPrefix(sdAndMsg, "[") {
		endSD := findStructuredDataEnd(sdAndMsg)
		if endSD > 0 {
			sd = sdAndMsg[:endSD]
			if len(sdAndMsg) > endSD && sdAndMsg[endSD] == ' ' {
				msg = sdAndMsg[endSD+1:]
			}
		} else {
			msg = sdAndMsg
		}
	} else {
		msg = sdAndMsg
	}

	return ParsedMessage{
		Priority:       pri,
		Facility:       facility,
		Severity:       sev,
		Timestamp:      ts,
		Hostname:       nilDash(fields[1]),
		AppName:        nilDash(fields[2]),
		ProcID:         nilDash(fields[3]),
		MsgID:          nilDash(fields[4]),
		StructuredData: sd,
		Message:        msg,
		Format:         "rfc5424",
	}, true
}

func findStructuredDataEnd(s string) int {
	depth := 0
	escaped := false
	lastEnd := 0
	for i := 0; i < len(s); i++ {
		c := s[i]
		if escaped {
			escaped = false
			continue
		}
		if c == '\\' {
			escaped = true
			continue
		}
		if c == '[' {
			depth++
		} else if c == ']' {
			if depth > 0 {
				depth--
			}
			if depth == 0 {
				lastEnd = i + 1
				if i+1 >= len(s) || s[i+1] != '[' {
					return lastEnd
				}
			}
		}
	}
	return lastEnd
}

func parseRFC3164(rest string, pri, facility int, sev string) (ParsedMessage, bool) {
	// Minimum RFC 3164 timestamp is 15 chars: "Jan  2 15:04:05"
	if len(rest) < 16 || rest[15] != ' ' {
		return ParsedMessage{}, false
	}
	tsStr := rest[:15]
	parsed, err := time.Parse("Jan _2 15:04:05", tsStr)
	if err != nil {
		return ParsedMessage{}, false
	}
	now := time.Now().UTC()
	ts := time.Date(now.Year(), parsed.Month(), parsed.Day(), parsed.Hour(), parsed.Minute(), parsed.Second(), 0, time.UTC)

	afterTS := rest[16:]
	spaceIdx := strings.IndexByte(afterTS, ' ')
	if spaceIdx <= 0 {
		return ParsedMessage{
			Priority:  pri,
			Facility:  facility,
			Severity:  sev,
			Timestamp: ts,
			Message:   afterTS,
			Format:    "rfc3164",
		}, true
	}

	host := afterTS[:spaceIdx]
	body := strings.TrimSpace(afterTS[spaceIdx+1:])
	app := ""
	if colonIdx := strings.IndexByte(body, ':'); colonIdx > 0 && colonIdx < 48 {
		tag := body[:colonIdx]
		if bracketIdx := strings.IndexByte(tag, '['); bracketIdx > 0 {
			app = tag[:bracketIdx]
		} else {
			app = tag
		}
		body = strings.TrimSpace(body[colonIdx+1:])
	}

	return ParsedMessage{
		Priority:  pri,
		Facility:  facility,
		Severity:  sev,
		Timestamp: ts,
		Hostname:  host,
		AppName:   app,
		Message:   body,
		Format:    "rfc3164",
	}, true
}

func nilDash(s string) string {
	if s == "-" {
		return ""
	}
	return s
}
