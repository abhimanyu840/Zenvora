{{/*
Expand the name of the chart.
*/}}
{{- define "zenvora.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Create a default fully qualified app name.
*/}}
{{- define "zenvora.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Create chart label.
*/}}
{{- define "zenvora.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Common labels.
*/}}
{{- define "zenvora.labels" -}}
helm.sh/chart: {{ include "zenvora.chart" . }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/part-of: zenvora
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
zenvora.io/profile: {{ .Values.global.profile | quote }}
zenvora.io/platform: {{ .Values.global.platform | quote }}
{{- end }}

{{/*
Selector labels for a component.
Usage: {{ include "zenvora.componentLabels" (dict "root" . "component" "gateway") }}
*/}}
{{- define "zenvora.componentLabels" -}}
app.kubernetes.io/name: {{ include "zenvora.name" .root }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end }}

{{/*
Image helper supporting global.imageRegistry air-gap prefixing.
Usage: {{ include "zenvora.image" (dict "root" . "image" .Values.gateway.image) }}
*/}}
{{- define "zenvora.image" -}}
{{- if .root.Values.global.imageRegistry -}}
{{- printf "%s/%s:%s" (.root.Values.global.imageRegistry | trimSuffix "/") .image.repository .image.tag -}}
{{- else -}}
{{- printf "%s:%s" .image.repository .image.tag -}}
{{- end -}}
{{- end }}

{{/*
Pod securityContext helper: omits runAsUser and fsGroup when null so OpenShift restricted-v2 SCC assigns UID/GID dynamically.
*/}}
{{- define "zenvora.podSecurityContext" -}}
runAsNonRoot: {{ .Values.podSecurityContext.runAsNonRoot }}
{{- if not (kindIs "invalid" .Values.podSecurityContext.runAsUser) }}
runAsUser: {{ .Values.podSecurityContext.runAsUser }}
{{- end }}
{{- if not (kindIs "invalid" .Values.podSecurityContext.fsGroup) }}
fsGroup: {{ .Values.podSecurityContext.fsGroup }}
{{- end }}
{{- with .Values.podSecurityContext.seccompProfile }}
seccompProfile:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- end }}

{{/*
Container securityContext helper: enforces non-privileged, read-only rootfs, drop ALL capabilities.
*/}}
{{- define "zenvora.containerSecurityContext" -}}
allowPrivilegeEscalation: {{ .Values.containerSecurityContext.allowPrivilegeEscalation }}
readOnlyRootFilesystem: {{ .Values.containerSecurityContext.readOnlyRootFilesystem }}
{{- with .Values.containerSecurityContext.capabilities }}
capabilities:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- end }}

{{/*
Secret name helpers.
*/}}
{{- define "zenvora.clickhouseSecretName" -}}
{{- default (printf "%s-clickhouse-auth" (include "zenvora.fullname" .)) .Values.secrets.clickhouseSecretName -}}
{{- end }}

{{- define "zenvora.postgresSecretName" -}}
{{- default (printf "%s-postgres-auth" (include "zenvora.fullname" .)) .Values.secrets.postgresSecretName -}}
{{- end }}

{{- define "zenvora.gatewayTlsSecretName" -}}
{{- default (printf "%s-gateway-tls" (include "zenvora.fullname" .)) .Values.secrets.gatewayTlsSecretName -}}
{{- end }}

{{- define "zenvora.seaweedfsSecretName" -}}
{{- default (printf "%s-seaweedfs-auth" (include "zenvora.fullname" .)) .Values.secrets.seaweedfsSecretName -}}
{{- end }}

{{/*
Effective queue backend ("lite" when global.profile == "lite", otherwise component/kafka).
"lite" is accepted by gateway/internal/sink.NewSink as an alias for direct ClickHouse writes (LiteSink).
*/}}
{{- define "zenvora.queueBackend" -}}
{{- if eq .Values.global.profile "lite" -}}
lite
{{- else -}}
{{ default "kafka" .Values.gateway.queueBackend }}
{{- end -}}
{{- end }}
