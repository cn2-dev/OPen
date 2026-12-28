import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import uiStore from '@/store/UIStore';
import chatgptAuth, { CHATGPT_MANAGE_USAGE_URL, ChatGPTAuthError } from '@/utils/chatgpt/auth';
import SafeView from '@/components/SafeView';
import { useNavigation, NavigationProp } from '@react-navigation/native';
import { PATHS } from '@/utils/paths';
import GoogleG from '@/assets/google-g.svg';
import { openverseAgentService } from '@/hermes/agent-service';
import { openverseModelDownload } from '@/hermes/model-download';

/** The user closed the browser - never shown. A Cancel on the provider's consent screen (`denied`) is, since an
 * ineligible sign-in leaves Cancel as the only way out of that screen. */
const SILENT_ERRORS = ['cancelled'];

/**
 * First sign-in disclosure: OPEN-VERSE signs the user in with their Google account and then uses it to sync
 * sessions, memory and context across devices. Resolves false when the user backs out.
 */
async function confirmSignIn(t: (key: string) => string): Promise<boolean> {
  const seen = await uiStore.getFromStorage('chatgpt_plan_notice_seen', false);
  if (seen) return true;
  return new Promise(resolve => {
    Alert.alert(
      t('onboarding.google_signin.notice_title'),
      t('onboarding.google_signin.notice_body'),
      [
        { text: t('common.cancel'), style: 'cancel', onPress: () => resolve(false) },
        {
          text: t('onboarding.google_signin.notice_confirm'),
          onPress: async () => {
            await uiStore.setToStorage('chatgpt_plan_notice_seen', true);
            resolve(true);
          },
        },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

/**
 * Google Sign-In screen - full screen OPEN-VERSE branded sign-in.
 * After successful sign-in, navigates to Home/WorkspaceChat.
 */
export default function GoogleSignInScreen() {
  const { t } = useTranslation();
  const navigation = useNavigation<NavigationProp<any>>();
  const [account, setAccount] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    chatgptAuth.getAccount().then(found => setAccount(found ? found.email : null));
  }, []);

  const signIn = async () => {
    setError(null);
    if (!(await confirmSignIn(t))) return;
    setBusy(true);
    try {
      const { email } = await chatgptAuth.signIn();
      setAccount(email);
      // Mark onboarding complete and go to home
      await uiStore.setToStorage('onboarding_welcome_completed', true);
      await uiStore.setToStorage('onboarding_google_signin_completed', true);
      await uiStore.setToStorage('onboarding_completed', true);
      // Sign-in IS the last onboarding step now, so the flag the retired
      // DataHandling screen used to write is set here - five live features gate
      // on it and would otherwise stay off until the next launch's repair pass.
      await uiStore.setToStorage('onboarding_data_handling_completed', true);
      uiStore.emitter.emit(uiStore.globalEvents.ONBOARDING_COMPLETED);

      // After successful Google sign-in, download the GGUF model and start the
      // embedded OPEN-VERSE local agent (CPython + llama.cpp) so the phone runs
      // agents locally, like Windows desktop.
      try {
        const modelPath = await openverseModelDownload.download(
          'llama-3.2-3b-instruct.Q4_K_M.gguf',
          (p) => {
            setBusy(true)
            // Could surface a progress UI here; for now we keep busy state
          }
        )
        await openverseAgentService.initializeAfterSignIn(modelPath)
      } catch {
        // Local agent start failure must not block sign-in completion.
        // The app still works as a remote companion to desktop.
      }
      navigation.reset({
        index: 0,
        routes: [{ name: PATHS.home }],
      });
    } catch (e: any) {
      const code = e instanceof ChatGPTAuthError ? e.code : null;
      if (code && SILENT_ERRORS.includes(code)) return;
      if (code === 'plan_usage_not_granted') setError(t('onboarding.google_signin.sign_in_not_allowed'));
      else if (code === 'not_eligible') setError(t('onboarding.google_signin.account_not_eligible'));
      else if (code === 'denied') setError(t('onboarding.google_signin.sign_in_denied'));
      else setError(t('onboarding.google_signin.sign_in_failed', { error: e?.message ?? String(e) }));
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    setBusy(true);
    try {
      await chatgptAuth.signOut();
      setAccount(null);
    } finally {
      setBusy(false);
    }
  };

  if (account === undefined) {
    return (
      <SafeView scrollable={false} containerClassNames="flex-1 bg-[#060a14]" safeAreaStyle={{ backgroundColor: '#060a14' }}>
        <View style={styles.container}>
          <ActivityIndicator size="large" color="#2563EB" />
        </View>
      </SafeView>
    );
  }

  if (!account) {
    return (
      <SafeView scrollable={false} containerClassNames="flex-1 bg-[#060a14]" safeAreaStyle={{ backgroundColor: '#060a14' }}>
        <View style={styles.signInContainer}>
          <View style={styles.signInHeader}>
            <Text style={styles.signInTitle}>{t('onboarding.google_signin.title')}</Text>
            <Text style={styles.signInSubtitle}>
              {t('onboarding.google_signin.subtitle')}
            </Text>
          </View>
          <TouchableOpacity
            disabled={busy}
            onPress={signIn}
            accessibilityRole="button"
            style={styles.signInButton}
            activeOpacity={0.8}
          >
            {busy
              ? <ActivityIndicator size="small" color="#0E0F0F" />
              : <GoogleG width={22} height={22} />}
            <Text className="text-[#0E0F0F] text-base font-semibold">{t('onboarding.google_signin.continue')}</Text>
          </TouchableOpacity>
          <Text style={styles.signInHint}>{t('onboarding.google_signin.hint')}</Text>
          <Text style={styles.signInNote}>{t('onboarding.google_signin.experimental_note')}</Text>
          {!!error && <Text style={styles.signInError}>{error}</Text>}
        </View>
      </SafeView>
    );
  }

  return (
    <SafeView scrollable={false} containerClassNames="flex-1 bg-[#060a14]" safeAreaStyle={{ backgroundColor: '#060a14' }}>
      <View style={styles.signedInContainer}>
        <View style={{ gap: 2 }}>
          <Text className="text-white text-base font-semibold" numberOfLines={1}>
            {t('onboarding.google_signin.signed_in_as', { email: account || t('onboarding.google_signin.your_account') })}
          </Text>
          <Text className="text-[#9F9FA0] text-sm">{t('onboarding.google_signin.sync_active')}</Text>
        </View>
        <View className="flex flex-row" style={{ gap: 20 }}>
          <TouchableOpacity onPress={() => Linking.openURL(CHATGPT_MANAGE_USAGE_URL)} hitSlop={8}>
            <Text className="text-[#7cd4fd] text-sm font-semibold">{t('onboarding.google_signin.manage_account')}</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={signOut} disabled={busy} hitSlop={8}>
            <Text className="text-[#f87171] text-sm font-semibold">{t('onboarding.google_signin.sign_out')}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </SafeView>
  );
}

// StyleSheet.create, not a bare object: without it `fontWeight`/`textAlign`
// widen to `string` and every `style={styles.*}` below fails to type-check.
const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  signInContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 24,
  },
  signInHeader: {
    alignItems: 'center',
    marginBottom: 32,
  },
  signInTitle: {
    color: '#FAFAFA',
    fontSize: 24,
    fontWeight: '700',
    textAlign: 'center',
    marginBottom: 8,
  },
  signInSubtitle: {
    color: '#A1A1AA',
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 32,
    paddingHorizontal: 16,
  },
  signInButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    height: 48,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: '#2563EB',
    borderRightColor: '#EF4444',
    backgroundColor: 'rgba(9, 13, 24, 0.9)',
    width: '100%',
    maxWidth: 300,
    alignSelf: 'center',
  },
  signInHint: {
    color: '#9F9FA0',
    fontSize: 13,
    textAlign: 'center',
    marginTop: 12,
  },
  signInNote: {
    color: '#F59E0B',
    fontSize: 13,
    textAlign: 'center',
    marginTop: 4,
  },
  signInError: {
    color: '#f87171',
    fontSize: 13,
    textAlign: 'center',
    marginTop: 12,
  },
  signedInContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 24,
  },
});
