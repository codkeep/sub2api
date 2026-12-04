package service

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"regexp"
	"strings"

	"github.com/tidwall/gjson"
	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

const qualityMaxRasterBytes = 768 << 10
const qualityRasterSideLimit = 4096
const qualityRasterPixelLimit = 4 << 20
const qualityFallbackDemote = "demote"

// This is a completeness hint. SVG is rendered only as an isolated image in the browser.
var qualitySVGHint = regexp.MustCompile(`(?is)<svg([[:space:]]([^<>"']|"[^"]*"|'[^']*')*)?(/>|>.*</svg[[:space:]]*>)`)
var qualityInlineRaster = regexp.MustCompile(`(?i)data:(image/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})`)

type QualityResultFormat struct {
	Display  string        `json:"display,omitempty"`
	Rules    []QualityRule `json:"rules,omitempty"`
	Fallback string        `json:"fallback,omitempty"`
}

type QualityRule struct {
	Label    string   `json:"label"`
	Tone     string   `json:"tone"`
	Match    string   `json:"match"`
	Keywords []string `json:"keywords"`
}

type QualityVerdict struct {
	Tone     string   `json:"tone,omitempty"`
	Label    string   `json:"label,omitempty"`
	Matched  []string `json:"matched_keywords,omitempty"`
	Fallback bool     `json:"fallback,omitempty"`
	Demote   bool     `json:"demote,omitempty"`
}

type QualityFormattedOutput struct {
	Kind    string         `json:"kind"`
	Text    string         `json:"text_preview,omitempty"`
	Image   string         `json:"image,omitempty"`
	Verdict QualityVerdict `json:"verdict"`
}

func (f *QualityResultFormat) Scan(src any) error { return scanQualityJSON(src, f) }
func (v *QualityVerdict) Scan(src any) error      { return scanQualityJSON(src, v) }

func scanQualityJSON(src any, dest any) error {
	switch value := src.(type) {
	case []byte:
		return json.Unmarshal(value, dest)
	case string:
		return json.Unmarshal([]byte(value), dest)
	default:
		return fmt.Errorf("invalid quality format column type %T", src)
	}
}

func qualityTone(value string) bool {
	return value == "pass" || value == "warning" || value == "fail"
}

func (f *QualityResultFormat) validate() error {
	switch f.Display {
	case "":
		f.Display = "auto"
	case "auto", "svg", "image", "text":
	default:
		return qualityBad("请选择有效的结果展示方式")
	}
	if f.Fallback != "" && f.Fallback != qualityFallbackDemote && !qualityTone(f.Fallback) {
		return qualityBad("请选择有效的未命中处理方式")
	}
	if len(f.Rules) > 12 {
		return qualityBad("每个模板最多支持 12 条判定规则")
	}
	for i := range f.Rules {
		r := &f.Rules[i]
		r.Label = strings.TrimSpace(r.Label)
		if r.Label == "" || len(r.Label) > 80 || strings.ContainsRune(r.Label, 0) || !qualityTone(r.Tone) || (r.Match != "any" && r.Match != "all") {
			return qualityBad(fmt.Sprintf("请检查第 %d 条规则的状态名称、颜色和匹配方式", i+1))
		}
		if len(r.Keywords) == 0 || len(r.Keywords) > 8 {
			return qualityBad(fmt.Sprintf("第 %d 条规则需要 1 至 8 个关键词", i+1))
		}
		seen := make(map[string]bool, len(r.Keywords))
		for k, raw := range r.Keywords {
			token := strings.TrimSpace(raw)
			key := strings.ToLower(token)
			if key == "" || len(token) > 120 || strings.ContainsRune(token, 0) || seen[key] {
				return qualityBad(fmt.Sprintf("第 %d 条规则有空白、重复或超过 120 字节的关键词", i+1))
			}
			seen[key], r.Keywords[k] = true, token
		}
	}
	return nil
}

func (f QualityResultFormat) rendersRaster() bool { return f.Display != "svg" && f.Display != "text" }

func qualityJudge(f QualityResultFormat, output string, job qualityJob) QualityVerdict {
	if len(f.Rules) > 0 && output != "" {
		lower := strings.ToLower(output)
		for _, rule := range f.Rules {
			var matched []string
			for _, word := range rule.Keywords {
				if job.code == "" && (strings.Contains(word, "{{code}}") || strings.Contains(word, "{{CODE}}") || strings.Contains(word, qualityCodePlaceholder)) {
					continue
				}
				expanded := word
				if strings.Contains(word, "{{") || strings.Contains(word, qualityCodePlaceholder) {
					expanded = qualityPrompt(word, job.code, job.model, job.account, false)
				}
				if expanded != "" && strings.Contains(lower, strings.ToLower(expanded)) {
					matched = append(matched, expanded)
				}
			}
			if len(matched) > 0 && (rule.Match == "any" || len(matched) == len(rule.Keywords)) {
				return QualityVerdict{Tone: rule.Tone, Label: rule.Label, Matched: matched}
			}
		}
	}
	if f.Fallback == qualityFallbackDemote {
		return QualityVerdict{Tone: "fail", Fallback: true, Demote: true}
	}
	if f.Fallback != "" {
		return QualityVerdict{Tone: f.Fallback, Fallback: true}
	}
	return QualityVerdict{}
}

func qualityFormatOutput(f QualityResultFormat, output string, raster qualityRaster) (v QualityFormattedOutput) {
	switch {
	case f.rendersRaster() && raster.image != "":
		v.Kind, v.Image = "image", raster.image
	case f.Display != "image" && f.Display != "text" && qualitySVGHint.MatchString(output):
		v.Kind = "svg"
	case strings.TrimSpace(output) != "":
		v.Kind = "text"
		// Keep the polling response compact; don't display base64 as a row of text.
		excerpt := qualityClean(output, 800)
		if i := strings.Index(strings.ToLower(excerpt), "data:image/"); i >= 0 {
			excerpt = excerpt[:i] + " …"
		} else if len(excerpt) < len(output) {
			excerpt += "…"
		}
		v.Text = qualityClean(strings.Join(strings.Fields(excerpt), " "), 800)
	}
	return
}

func PreviewQualityTemplate(f QualityResultFormat, sample string) (QualityFormattedOutput, error) {
	if len(sample) > qualityOutputLimit || strings.TrimSpace(sample) == "" {
		return QualityFormattedOutput{}, qualityBad("请输入不超过 128 KiB 的样例输出")
	}
	if err := f.validate(); err != nil {
		return QualityFormattedOutput{}, err
	}
	sample = qualityClean(sample, qualityOutputLimit)
	var raster qualityRaster
	if f.rendersRaster() {
		raster = qualityTextRaster(sample)
	}
	preview := qualityFormatOutput(f, sample, raster)
	preview.Verdict = qualityJudge(f, sample, qualityJob{code: "ABCDEFGH", model: "demo-model", account: 123})
	return preview, nil
}

type qualityRaster struct{ image, thumb string }

func qualityEncodeRaster(mime, data string) (r qualityRaster) {
	if data == "" || len(data) > base64.StdEncoding.EncodedLen(qualityMaxRasterBytes) {
		return r
	}
	b, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		b, err = base64.RawStdEncoding.DecodeString(data)
	}
	if err != nil || len(b) > qualityMaxRasterBytes {
		return r
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(b))
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > qualityRasterSideLimit || cfg.Height > qualityRasterSideLimit || cfg.Width*cfg.Height > qualityRasterPixelLimit {
		return r
	}
	actual := "image/" + format
	switch actual {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
	default:
		return r
	}
	if mime != "" && !strings.EqualFold(mime, actual) {
		return r
	}
	img, _, err := image.Decode(bytes.NewReader(b))
	if err != nil || img.Bounds().Dx() != cfg.Width || img.Bounds().Dy() != cfg.Height {
		return r
	}
	// Encode a small gallery-only thumbnail once, rather than loading full images on scroll.
	w, h := cfg.Width, cfg.Height
	if w > 320 || h > 240 {
		if w*240 >= h*320 {
			w, h = 320, max(1, h*320/w)
		} else {
			w, h = max(1, w*240/h), 240
		}
	}
	dst := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.Draw(dst, dst.Bounds(), image.NewUniform(color.White), image.Point{}, draw.Src)
	draw.ApproxBiLinear.Scale(dst, dst.Bounds(), img, img.Bounds(), draw.Over, nil)
	var thumb bytes.Buffer
	if jpeg.Encode(&thumb, dst, &jpeg.Options{Quality: 75}) != nil {
		return r
	}
	return qualityRaster{
		image: "data:" + actual + ";base64," + base64.StdEncoding.EncodeToString(b),
		thumb: "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(thumb.Bytes()),
	}
}

func qualityTextRaster(text string) qualityRaster {
	// Check only a few candidates per response; never fetch URLs or arbitrary MIME types.
	for _, idx := range qualityInlineRaster.FindAllStringSubmatchIndex(text, 4) {
		if r := qualityEncodeRaster(text[idx[2]:idx[3]], text[idx[4]:idx[5]]); r.image != "" {
			return r
		}
	}
	return qualityRaster{}
}

func qualityGatewayRaster(path string, body gjson.Result) (r qualityRaster) {
	switch path {
	case "/v1/responses":
		body.Get("output").ForEach(func(_, item gjson.Result) bool {
			if item.Get("type").String() == "image_generation_call" {
				r = qualityEncodeRaster("", item.Get("result").String())
				return false // At most one structured image per response.
			}
			return true
		})
	case "/v1/chat/completions":
		message := body.Get("choices.0.message")
		r = qualityTextRaster(message.Get("images.0.image_url.url").String())
		if r.image == "" {
			message.Get("content").ForEach(func(_, item gjson.Result) bool {
				if item.Get("type").String() == "image_url" {
					r = qualityTextRaster(item.Get("image_url.url").String())
					return false
				}
				return true
			})
		}
	case "/v1/messages", "/v1/systemone":
		// No inline raster shape is defined by these quality probe protocols.
	default:
		body.Get("candidates.0.content.parts").ForEach(func(_, item gjson.Result) bool {
			part := item.Get("inlineData")
			if !part.Exists() {
				part = item.Get("inline_data")
			}
			if part.Exists() && !item.Get("thought").Bool() {
				r = qualityEncodeRaster(firstNonEmpty(part.Get("mimeType").String(), part.Get("mime_type").String()), part.Get("data").String())
				return false
			}
			return true
		})
	}
	return
}
