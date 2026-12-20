package netflow

import (
	"container/list"
	"sync"
	"sync/atomic"
	"time"
)

const (
	// DefaultMaxTemplates caps cached NetFlow v9 / IPFIX templates.
	DefaultMaxTemplates = 4096
	// DefaultTemplateTTL is the maximum age of a cached template before expiry.
	DefaultTemplateTTL = 30 * time.Minute
)

// TemplateKey uniquely identifies a NetFlow v9 or IPFIX template.
type TemplateKey struct {
	ExporterIP string
	DomainID   uint32
	TemplateID uint16
}

// TemplateField describes a single field in a NetFlow v9 or IPFIX template.
type TemplateField struct {
	Type         uint16
	Length       uint16
	EnterpriseID uint32
	IsEnterprise bool
}

// Template represents a parsed NetFlow v9 or IPFIX template.
type Template struct {
	Key       TemplateKey
	Fields    []TemplateField
	IsOptions bool
	ScopeLen  int
	UpdatedAt time.Time
}

type cacheEntry struct {
	key      TemplateKey
	template Template
}

// TemplateCacheStats holds atomic observability counters for TemplateCache.
type TemplateCacheStats struct {
	Hits       atomic.Uint64
	Misses     atomic.Uint64
	Evictions  atomic.Uint64
	Expirations atomic.Uint64
}

// TemplateCache is a bounded, mutex-protected LRU + TTL cache for NetFlow v9 / IPFIX templates.
type TemplateCache struct {
	maxTemplates int
	ttl          time.Duration
	mu           sync.Mutex
	ll           *list.List
	items        map[TemplateKey]*list.Element
	stats        TemplateCacheStats
}

// NewTemplateCache constructs a TemplateCache with the given capacity and TTL.
func NewTemplateCache(maxTemplates int, ttl time.Duration) *TemplateCache {
	if maxTemplates <= 0 {
		maxTemplates = DefaultMaxTemplates
	}
	if ttl <= 0 {
		ttl = DefaultTemplateTTL
	}
	return &TemplateCache{
		maxTemplates: maxTemplates,
		ttl:          ttl,
		ll:           list.New(),
		items:        make(map[TemplateKey]*list.Element),
	}
}

// Put inserts or updates a template in the cache, evicting the LRU entry if full.
func (c *TemplateCache) Put(tpl Template, now time.Time) {
	if now.IsZero() {
		now = time.Now().UTC()
	}
	tpl.UpdatedAt = now

	c.mu.Lock()
	defer c.mu.Unlock()

	if elem, ok := c.items[tpl.Key]; ok {
		elem.Value = &cacheEntry{key: tpl.Key, template: tpl}
		c.ll.MoveToFront(elem)
		return
	}

	if c.ll.Len() >= c.maxTemplates {
		oldest := c.ll.Back()
		if oldest != nil {
			c.ll.Remove(oldest)
			delete(c.items, oldest.Value.(*cacheEntry).key)
			c.stats.Evictions.Add(1)
		}
	}

	elem := c.ll.PushFront(&cacheEntry{key: tpl.Key, template: tpl})
	c.items[tpl.Key] = elem
}

// Get retrieves a template by key, returning false if missing or expired.
func (c *TemplateCache) Get(key TemplateKey, now time.Time) (Template, bool) {
	if now.IsZero() {
		now = time.Now().UTC()
	}

	c.mu.Lock()
	defer c.mu.Unlock()

	elem, ok := c.items[key]
	if !ok {
		c.stats.Misses.Add(1)
		return Template{}, false
	}

	entry := elem.Value.(*cacheEntry)
	if now.Sub(entry.template.UpdatedAt) > c.ttl {
		c.ll.Remove(elem)
		delete(c.items, key)
		c.stats.Expirations.Add(1)
		c.stats.Misses.Add(1)
		return Template{}, false
	}

	c.ll.MoveToFront(elem)
	c.stats.Hits.Add(1)
	return entry.template, true
}

// Len returns the current number of cached templates.
func (c *TemplateCache) Len() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.ll.Len()
}

// Stats returns a pointer to the cache's atomic stats.
func (c *TemplateCache) Stats() *TemplateCacheStats {
	return &c.stats
}
