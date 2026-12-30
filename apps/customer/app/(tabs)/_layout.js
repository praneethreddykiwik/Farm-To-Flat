import React, { useEffect } from 'react';
import { Tabs, useRouter } from 'expo-router';
import { useSelector } from 'react-redux';
import { TabBar } from '../../src/components/TabBar';
import { colors } from '../../src/theme';
import { selectPlannerTab } from '../../src/features/role/roleSlice';
import { selectLanguage } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';
import { usePostInstallSourceMutation } from '../../src/api/api';
import { sendInstallSourceOnce } from '../../src/lib/tracking';

export default function TabsLayout() {
  const router = useRouter();
  // The AI meal planner is gated: only staff numbers granted AI access — and super admin —
  // see it. Normal customers don't. Managed on the admin "Access & roles" page.
  const aiVisible = useSelector(selectPlannerTab);
  const lang = useSelector(selectLanguage);
  // The tabs only mount once signed in: hand the install link's tag (Android) to the server once.
  const [postInstallSource] = usePostInstallSourceMutation();
  useEffect(() => {
    sendInstallSourceOnce(postInstallSource);
  }, [postInstallSource]);
  return (
    <Tabs
      tabBar={(props) => <TabBar {...props} />}
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: colors.canvas },
        lazy: true,
        // Freeze inactive tabs so backgrounded screens do no render/animation work — keeps the app
        // responsive no matter how much you navigate between tabs.
        freezeOnBlur: true,
      }}
    >
      <Tabs.Screen name="index" options={{ title: t('shopTabHome', lang) }} />
      <Tabs.Screen
        name="plan"
        options={{ title: t('shopTabPlanner', lang), href: aiVisible ? undefined : null }}
      />
      <Tabs.Screen
        name="bag"
        options={{ title: t('shopTabBasket', lang) }}
        listeners={{
          tabPress: (/** @type {any} */ e) => {
            e.preventDefault();
            router.push('/cart');
          },
        }}
      />
      <Tabs.Screen name="orders" options={{ title: t('shopTabOrders', lang) }} />
      <Tabs.Screen name="categories" options={{ title: t('shopTabCategories', lang) }} />
      {/* Wallet moved into Profile: keep the route (Profile pushes /wallet) but off the tab bar. */}
      <Tabs.Screen name="wallet" options={{ title: t('wallet', lang), href: null }} />
      <Tabs.Screen
        name="account"
        options={{ title: t('shopTabProfile', lang) }}
        listeners={{
          tabPress: (/** @type {any} */ e) => {
            e.preventDefault();
            router.push('/profile');
          },
        }}
      />
    </Tabs>
  );
}
