import { useEffect, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { Button, Modal, Select, Tabs } from '@zenvora/design-system';
import { apiFetch } from '../api/client';
import { useI18n } from '../i18n';
import { useAppDispatch, useAppSelector } from '../store/store';
import {
  hydrateUserPreferences,
  setColorBlindMode,
  setDefaultLandingPage,
  setDirectionOverride,
  setHighContrast,
  setLanguage,
  setNotificationRules,
  setPreferencesModalOpen,
  setReducedMotion,
  setThemeMode,
  setTimezone,
  setUiDensity,
  type ColorBlindMode,
  type DirectionOverride,
  type ReducedMotionPreference,
  type ThemeMode,
  type UiDensity,
} from '../store/uiShellSlice';

const styles = stylex.create({
  body: {
    display: 'flex',
    flexDirection: 'column',
    gap: 16,
    minWidth: 420,
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    paddingTop: 8,
  },
  field: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
  },
  label: {
    fontSize: 12,
    fontWeight: 600,
  },
  checkboxRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    padding: '6px 0',
  },
  footer: {
    display: 'flex',
    justifyContent: 'flex-end',
    gap: 8,
    paddingTop: 12,
  },
});

const LANDING_PAGE_OPTIONS = [
  { value: '/home', label: 'Home' },
  { value: '/servers', label: 'Servers' },
  { value: '/problems', label: 'Problems' },
  { value: '/metrics', label: 'Metrics' },
  { value: '/dashboards', label: 'Dashboards' },
  { value: '/slos', label: 'SLOs' },
];

export function UserPreferencesModal() {
  const dispatch = useAppDispatch();
  const { t } = useI18n();
  const open = useAppSelector((s) => s.uiShell.preferencesModalOpen);
  const token = useAppSelector((s) => s.auth.token);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);

  const defaultLandingPage = useAppSelector((s) => s.uiShell.defaultLandingPage);
  const themeMode = useAppSelector((s) => s.uiShell.themeMode);
  const uiDensity = useAppSelector((s) => s.uiShell.uiDensity);
  const timezone = useAppSelector((s) => s.uiShell.timezone);
  const language = useAppSelector((s) => s.uiShell.language);
  const highContrast = useAppSelector((s) => s.uiShell.highContrast);
  const reducedMotion = useAppSelector((s) => s.uiShell.reducedMotion);
  const colorBlindMode = useAppSelector((s) => s.uiShell.colorBlindMode);
  const directionOverride = useAppSelector((s) => s.uiShell.directionOverride);
  const notificationRules = useAppSelector((s) => s.uiShell.notificationRules);

  const [tab, setTab] = useState('general');
  const [draftLanding, setDraftLanding] = useState(defaultLandingPage);
  const [draftTheme, setDraftTheme] = useState<ThemeMode>(themeMode);
  const [draftDensity, setDraftDensity] = useState<UiDensity>(uiDensity);
  const [draftTimezone, setDraftTimezone] = useState(timezone);
  const [draftLanguage, setDraftLanguage] = useState(language);
  const [draftHighContrast, setDraftHighContrast] = useState(highContrast);
  const [draftReducedMotion, setDraftReducedMotion] = useState<ReducedMotionPreference>(reducedMotion);
  const [draftColorBlind, setDraftColorBlind] = useState<ColorBlindMode>(colorBlindMode);
  const [draftDirection, setDraftDirection] = useState<DirectionOverride>(directionOverride);
  const [draftRules, setDraftRules] = useState(notificationRules);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDraftLanding(defaultLandingPage);
    setDraftTheme(themeMode);
    setDraftDensity(uiDensity);
    setDraftTimezone(timezone);
    setDraftLanguage(language);
    setDraftHighContrast(highContrast);
    setDraftReducedMotion(reducedMotion);
    setDraftColorBlind(colorBlindMode);
    setDraftDirection(directionOverride);
    setDraftRules(notificationRules);

    if (token && dataMode !== 'demo') {
      void apiFetch<{
        default_landing_page?: string;
        defaultLandingPage?: string;
        theme_mode?: ThemeMode;
        themeMode?: ThemeMode;
        ui_density?: UiDensity;
        uiDensity?: UiDensity;
        timezone?: string;
        language?: string;
        high_contrast?: boolean;
        highContrast?: boolean;
        reduced_motion?: ReducedMotionPreference;
        reducedMotion?: ReducedMotionPreference;
        color_blind_mode?: ColorBlindMode;
        colorBlindMode?: ColorBlindMode;
        direction_override?: DirectionOverride;
        directionOverride?: DirectionOverride;
        notification_rules?: Partial<typeof notificationRules>;
        notificationRules?: Partial<typeof notificationRules>;
      }>('/api/v1/users/me/preferences', token)
        .then((res) => {
          dispatch(
            hydrateUserPreferences({
              defaultLandingPage: res.defaultLandingPage ?? res.default_landing_page,
              themeMode: res.themeMode ?? res.theme_mode,
              uiDensity: res.uiDensity ?? res.ui_density,
              timezone: res.timezone,
              language: res.language,
              highContrast: res.highContrast ?? res.high_contrast,
              reducedMotion: res.reducedMotion ?? res.reduced_motion,
              colorBlindMode: res.colorBlindMode ?? res.color_blind_mode,
              directionOverride: res.directionOverride ?? res.direction_override,
              notificationRules: res.notificationRules ?? res.notification_rules,
            }),
          );
        })
        .catch(() => {
          // Keep local preferences when endpoint is unavailable
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, token, dataMode, dispatch]);

  const handleSave = async () => {
    setSaving(true);
    dispatch(setDefaultLandingPage(draftLanding));
    dispatch(setThemeMode(draftTheme));
    dispatch(setUiDensity(draftDensity));
    dispatch(setTimezone(draftTimezone));
    dispatch(setLanguage(draftLanguage));
    dispatch(setHighContrast(draftHighContrast));
    dispatch(setReducedMotion(draftReducedMotion));
    dispatch(setColorBlindMode(draftColorBlind));
    dispatch(setDirectionOverride(draftDirection));
    dispatch(setNotificationRules(draftRules));

    if (token && dataMode !== 'demo') {
      try {
        await apiFetch('/api/v1/users/me/preferences', token, {
          method: 'PUT',
          body: JSON.stringify({
            defaultLandingPage: draftLanding,
            themeMode: draftTheme,
            uiDensity: draftDensity,
            timezone: draftTimezone,
            language: draftLanguage,
            highContrast: draftHighContrast,
            reducedMotion: draftReducedMotion,
            colorBlindMode: draftColorBlind,
            directionOverride: draftDirection,
            notificationRules: draftRules,
          }),
        });
      } catch {
        // Local Redux + localStorage state already updated
      }
    }
    setSaving(false);
    dispatch(setPreferencesModalOpen(false));
  };

  return (
    <Modal
      open={open}
      onClose={() => dispatch(setPreferencesModalOpen(false))}
      title={t('preferences.title')}
    >
      <div {...stylex.props(styles.body)}>
        <Tabs
          items={[
            { id: 'general', label: t('preferences.tabs.general') },
            { id: 'appearance', label: t('preferences.tabs.appearance') },
            { id: 'notifications', label: t('preferences.tabs.notifications') },
          ]}
          activeId={tab}
          onChange={setTab}
        />

        {tab === 'general' ? (
          <div {...stylex.props(styles.section)}>
            <div {...stylex.props(styles.field)}>
              <label htmlFor="pref-landing" {...stylex.props(styles.label)}>
                {t('preferences.defaultLandingPage')}
              </label>
              <Select
                id="pref-landing"
                value={draftLanding}
                onChange={(e) => setDraftLanding(e.target.value)}
                options={LANDING_PAGE_OPTIONS}
              />
            </div>

            <div {...stylex.props(styles.field)}>
              <label htmlFor="pref-language" {...stylex.props(styles.label)}>
                {t('preferences.language')}
              </label>
              <Select
                id="pref-language"
                value={draftLanguage}
                onChange={(e) => setDraftLanguage(e.target.value)}
                options={[
                  { value: 'en', label: 'English (en)' },
                  { value: 'es', label: 'Español (es)' },
                ]}
              />
            </div>

            <div {...stylex.props(styles.field)}>
              <label htmlFor="pref-timezone" {...stylex.props(styles.label)}>
                {t('preferences.timezone')}
              </label>
              <Select
                id="pref-timezone"
                value={draftTimezone}
                onChange={(e) => setDraftTimezone(e.target.value)}
                options={[
                  { value: 'UTC', label: 'UTC' },
                  { value: 'America/New_York', label: 'America/New_York' },
                  { value: 'Europe/London', label: 'Europe/London' },
                  { value: 'Asia/Calcutta', label: 'Asia/Calcutta' },
                  { value: 'Asia/Tokyo', label: 'Asia/Tokyo' },
                ]}
              />
            </div>
          </div>
        ) : null}

        {tab === 'appearance' ? (
          <div {...stylex.props(styles.section)}>
            <div {...stylex.props(styles.field)}>
              <label htmlFor="pref-theme" {...stylex.props(styles.label)}>
                {t('preferences.theme')}
              </label>
              <Select
                id="pref-theme"
                value={draftTheme}
                onChange={(e) => setDraftTheme(e.target.value as ThemeMode)}
                options={[
                  { value: 'system', label: 'System' },
                  { value: 'light', label: 'Light' },
                  { value: 'dark', label: 'Dark' },
                ]}
              />
            </div>

            <div {...stylex.props(styles.field)}>
              <label htmlFor="pref-density" {...stylex.props(styles.label)}>
                {t('preferences.density')}
              </label>
              <Select
                id="pref-density"
                value={draftDensity}
                onChange={(e) => setDraftDensity(e.target.value as UiDensity)}
                options={[
                  { value: 'comfortable', label: 'Comfortable' },
                  { value: 'compact', label: 'Compact' },
                ]}
              />
            </div>

            <div {...stylex.props(styles.field)}>
              <label htmlFor="pref-motion" {...stylex.props(styles.label)}>
                {t('preferences.reducedMotion')}
              </label>
              <Select
                id="pref-motion"
                value={draftReducedMotion}
                onChange={(e) => setDraftReducedMotion(e.target.value as ReducedMotionPreference)}
                options={[
                  { value: 'system', label: 'System' },
                  { value: 'reduce', label: 'Reduce' },
                  { value: 'no-preference', label: 'No preference' },
                ]}
              />
            </div>

            <div {...stylex.props(styles.field)}>
              <label htmlFor="pref-colorblind" {...stylex.props(styles.label)}>
                {t('preferences.colorBlindMode')}
              </label>
              <Select
                id="pref-colorblind"
                value={draftColorBlind}
                onChange={(e) => setDraftColorBlind(e.target.value as ColorBlindMode)}
                options={[
                  { value: 'standard', label: 'Standard' },
                  { value: 'deuteranopia', label: 'Deuteranopia' },
                  { value: 'protanopia', label: 'Protanopia' },
                  { value: 'tritanopia', label: 'Tritanopia' },
                ]}
              />
            </div>

            <div {...stylex.props(styles.field)}>
              <label htmlFor="pref-direction" {...stylex.props(styles.label)}>
                {t('preferences.direction')}
              </label>
              <Select
                id="pref-direction"
                value={draftDirection}
                onChange={(e) => setDraftDirection(e.target.value as DirectionOverride)}
                options={[
                  { value: 'auto', label: 'Auto' },
                  { value: 'ltr', label: 'LTR' },
                  { value: 'rtl', label: 'RTL' },
                ]}
              />
            </div>

            <label {...stylex.props(styles.checkboxRow)}>
              <span {...stylex.props(styles.label)}>{t('preferences.highContrast')}</span>
              <input
                type="checkbox"
                checked={draftHighContrast}
                onChange={(e) => setDraftHighContrast(e.target.checked)}
              />
            </label>
          </div>
        ) : null}

        {tab === 'notifications' ? (
          <div {...stylex.props(styles.section)}>
            {(
              [
                ['problem', t('preferences.rules.problem')],
                ['assignment', t('preferences.rules.assignment')],
                ['mention', t('preferences.rules.mention')],
                ['system', t('preferences.rules.system')],
              ] as const
            ).map(([key, label]) => (
              <label key={key} {...stylex.props(styles.checkboxRow)}>
                <span {...stylex.props(styles.label)}>{label}</span>
                <input
                  type="checkbox"
                  checked={draftRules[key]}
                  onChange={(e) =>
                    setDraftRules((prev) => ({ ...prev, [key]: e.target.checked }))
                  }
                />
              </label>
            ))}
          </div>
        ) : null}

        <div {...stylex.props(styles.footer)}>
          <Button
            variant="secondary"
            onClick={() => dispatch(setPreferencesModalOpen(false))}
            disabled={saving}
          >
            {t('preferences.cancel')}
          </Button>
          <Button variant="primary" onClick={() => void handleSave()} disabled={saving}>
            {saving ? t('preferences.saving') : t('preferences.save')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
