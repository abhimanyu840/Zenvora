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

{{/*
Reusable PodDisruptionBudget helper.
Usage: {{ include "zenvora.pdb" (dict "root" . "component" "clickhouse-keeper" "minAvailable" 2) }}
Optional keys: name, maxUnavailable.
*/}}
{{- define "zenvora.pdb" -}}
{{- $fullname := include "zenvora.fullname" .root -}}
{{- $name := default (printf "%s-%s" $fullname .component) .name -}}
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: {{ $name }}
  labels:
    {{- include "zenvora.labels" .root | nindent 4 }}
    {{- include "zenvora.componentLabels" (dict "root" .root "component" .component) | nindent 4 }}
spec:
  {{- if hasKey . "maxUnavailable" }}
  maxUnavailable: {{ .maxUnavailable }}
  {{- else }}
  minAvailable: {{ default 1 .minAvailable }}
  {{- end }}
  selector:
    matchLabels:
      {{- include "zenvora.componentLabels" (dict "root" .root "component" .component) | nindent 6 }}
{{- end }}

{{/*
Reusable HorizontalPodAutoscaler helper.
Usage: {{ include "zenvora.hpa" (dict "root" . "component" "api" "minReplicas" 2 "maxReplicas" 10 "targetCPUUtilizationPercentage" 70) }}
Optional keys: name, targetName, targetKind.
*/}}
{{- define "zenvora.hpa" -}}
{{- $fullname := include "zenvora.fullname" .root -}}
{{- $name := default (printf "%s-%s" $fullname .component) .name -}}
{{- $targetName := default (printf "%s-%s" $fullname .component) .targetName -}}
{{- $targetKind := default "Deployment" .targetKind -}}
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: {{ $name }}
  labels:
    {{- include "zenvora.labels" .root | nindent 4 }}
    {{- include "zenvora.componentLabels" (dict "root" .root "component" .component) | nindent 4 }}
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: {{ $targetKind }}
    name: {{ $targetName }}
  minReplicas: {{ default 2 .minReplicas }}
  maxReplicas: {{ default 10 .maxReplicas }}
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: {{ default 70 .targetCPUUtilizationPercentage }}
{{- end }}

{{/*
Reusable topologySpreadConstraints helper.
Usage: {{ include "zenvora.topologySpread" (dict "root" . "component" "gateway") | nindent 8 }}
Optional keys: maxSkew, topologyKey, whenUnsatisfiable.
*/}}
{{- define "zenvora.topologySpread" -}}
- maxSkew: {{ default 1 .maxSkew }}
  topologyKey: {{ default "kubernetes.io/hostname" .topologyKey }}
  whenUnsatisfiable: {{ default "ScheduleAnyway" .whenUnsatisfiable }}
  labelSelector:
    matchLabels:
      {{- include "zenvora.componentLabels" (dict "root" .root "component" .component) | nindent 6 }}
{{- end }}
