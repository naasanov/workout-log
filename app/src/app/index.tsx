import { Redirect } from 'expo-router';

// The product screens arrive in later tasks; until then the app opens on the showcase.
export default function Index() {
  return <Redirect href="/showcase" />;
}
