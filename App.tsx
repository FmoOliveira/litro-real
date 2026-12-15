import { StatusBar } from 'expo-status-bar';
import * as Location from 'expo-location';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { ApiError, Distanced, Fuel, fetchFuels, stationsNear, withRoadDistance } from './src/api';
import { brandLogoUrl, brandMonogram } from './src/brands';
import { DEFAULT_PROFILE, Profile, RankedStation, brandKey, rankStations, sanitizeProfile } from './src/savings';
import { loadProfile, saveProfile } from './src/settings';

// Below this a detour isn't worth the time, even if it's technically cheaper.
const WORTH_IT_EUR = 0.5;

const eur = (v: number) => `${v.toFixed(2).replace('.', ',')}\u00a0€`;
const eurL = (v: number) => `${v.toFixed(3).replace('.', ',')}\u00a0€/L`;
const km = (v: number) => `${v.toFixed(1).replace('.', ',')}\u00a0km`;
const signedEur = (v: number) => {
  const cents = Math.round(v * 100);
  return `${cents > 0 ? '+' : cents < 0 ? '−' : ''}${eur(Math.abs(cents) / 100)}`;
};
const show = (v: number) => String(v).replace('.', ',');
const parseNum = (t: string) => {
  const v = Number(t.replace(',', '.'));
  return t.trim() !== '' && Number.isFinite(v) ? v : null;
};

type Search =
  | { state: 'idle' }
  | { state: 'loading'; step: string }
  | { state: 'error'; message: string }
  | { state: 'done'; stations: Distanced[]; estimated: boolean };

function NumberField(props: { label: string; value: number; onChange: (v: number) => void; suffix: string }) {
  const [text, setText] = useState(show(props.value));
  useEffect(() => setText(show(props.value)), [props.value]);
  const commit = () => {
    const v = parseNum(text);
    if (v === null) setText(show(props.value));
    else if (v !== props.value) props.onChange(v);
  };
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{props.label}</Text>
      <View style={styles.fieldRow}>
        <TextInput
          accessibilityLabel={props.label}
          style={styles.input}
          keyboardType="decimal-pad"
          returnKeyType="done"
          value={text}
          onChangeText={setText}
          onSubmitEditing={commit}
          onBlur={commit}
        />
        <Text style={styles.suffix}>{props.suffix}</Text>
      </View>
    </View>
  );
}

// Decorative: the brand name is already in the card text, so screen readers skip the logo.
function BrandLogo({ brand }: { brand: string }) {
  const url = brandLogoUrl(brand);
  const [failed, setFailed] = useState(false);
  if (url && !failed) {
    return (
      <View style={[styles.logo, styles.logoTile]} aria-hidden>
        <Image source={{ uri: url }} style={styles.logoImage} onError={() => setFailed(true)} testID="brand-logo" />
      </View>
    );
  }
  const { initials, color } = brandMonogram(brand);
  return (
    <View style={[styles.logo, styles.monogram, { backgroundColor: color }]} aria-hidden testID="brand-monogram">
      <Text style={styles.monogramText}>{initials}</Text>
    </View>
  );
}

export default function App() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [fuels, setFuels] = useState<Fuel[]>([]);
  const [search, setSearch] = useState<Search>({ state: 'idle' });
  const [showDiscounts, setShowDiscounts] = useState(false);
  const runId = useRef(0);

  useEffect(() => {
    loadProfile().then(setProfile);
    fetchFuels().then(setFuels).catch(() => setFuels([]));
  }, []);

  const update = useCallback((patch: Partial<Profile>) => {
    setProfile((p) => {
      const next = sanitizeProfile({ ...(p ?? DEFAULT_PROFILE), ...patch });
      saveProfile(next).catch(() => {});
      return next;
    });
  }, []);

  const run = useCallback(async (fuel: string, radiusKm: number) => {
    const id = ++runId.current; // results of a superseded search are dropped
    const set = (s: Search) => id === runId.current && setSearch(s);
    try {
      set({ state: 'loading', step: 'A obter localização…' });
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== 'granted') {
        set({ state: 'error', message: 'Precisamos da tua localização para encontrar postos perto de ti.' });
        return;
      }
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      const { latitude: lat, longitude: lng } = pos.coords;
      set({ state: 'loading', step: 'A carregar preços DGEG…' });
      const near = await stationsNear(fuel, lat, lng, radiusKm);
      if (near.length === 0) {
        set({ state: 'error', message: `Sem postos com este combustível num raio de ${radiusKm} km (os dados DGEG cobrem só o continente).` });
        return;
      }
      set({ state: 'loading', step: 'A calcular distâncias por estrada…' });
      const { stations, estimated } = await withRoadDistance(lat, lng, near);
      set({ state: 'done', stations, estimated });
    } catch (e) {
      set({ state: 'error', message: e instanceof ApiError ? e.message : 'Algo correu mal. Tenta outra vez.' });
    }
  }, []);

  // Fuel and radius change *which* stations exist; litres, consumption and discounts only re-rank locally.
  const fuel = profile?.fuel;
  const radius = profile?.radiusKm;
  useEffect(() => {
    if (fuel && radius) run(fuel, radius);
  }, [fuel, radius, run]);

  const ranked = useMemo<RankedStation[]>(
    () => (profile && search.state === 'done' ? rankStations(search.stations, profile) : []),
    [profile, search],
  );
  const brands = useMemo(
    () => [...new Set(search.state === 'done' ? search.stations.map((s) => brandKey(s.brand)) : [])].sort(),
    [search],
  );

  if (!profile) {
    return (
      <View style={styles.center}>
        <ActivityIndicator />
      </View>
    );
  }

  const best = ranked[0];
  const nearest = ranked.find((r) => r.isNearest);
  const worthIt = best !== undefined && !best.isNearest && best.savingVsNearest >= WORTH_IT_EUR;
  const fuelInfo = fuels.find((f) => f.slug === profile.fuel);

  const header = (
    <View>
      <Text style={styles.title} accessibilityRole="header">Litro Real</Text>
      <Text style={styles.subtitle}>Vale a pena ir ao posto mais barato — ou o desvio come a poupança?</Text>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chips}>
        {(fuels.length ? fuels : [{ slug: profile.fuel, name: profile.fuel, avgPrice: null, date: '' }]).map((f) => (
          <Pressable
            key={f.slug}
            accessibilityRole="button"
            aria-selected={f.slug === profile.fuel}
            onPress={() => update({ fuel: f.slug })}
            style={[styles.chip, f.slug === profile.fuel && styles.chipOn]}
          >
            <Text style={[styles.chipText, f.slug === profile.fuel && styles.chipTextOn]}>{f.name}</Text>
          </Pressable>
        ))}
      </ScrollView>

      <View style={styles.fields}>
        <NumberField label="Abasteço" suffix="L" value={profile.litres} onChange={(v) => update({ litres: v })} />
        <NumberField label="Consumo" suffix="L/100" value={profile.consumptionL100} onChange={(v) => update({ consumptionL100: v })} />
        <NumberField label="Raio" suffix="km" value={profile.radiusKm} onChange={(v) => update({ radiusKm: v })} />
      </View>
      {fuelInfo?.avgPrice ? (
        <Text style={styles.hint}>
          Só metes 20 €? São ~{Math.round(20 / fuelInfo.avgPrice)} L à média nacional ({eurL(fuelInfo.avgPrice)}).
        </Text>
      ) : null}

      <Pressable accessibilityRole="button" aria-expanded={showDiscounts} onPress={() => setShowDiscounts((v) => !v)}>
        <Text style={styles.link}>{showDiscounts ? '▾' : '▸'} Os meus descontos por marca (cartões, supermercado)</Text>
      </Pressable>
      {showDiscounts && (
        <View style={styles.discounts}>
          {brands.length === 0 && <Text style={styles.hint}>Faz uma pesquisa para veres as marcas perto de ti.</Text>}
          {brands.map((b) => (
            <View key={b} style={styles.discountField}>
              <NumberField
                label={b}
                suffix="cênt/L"
                value={Math.round((profile.discounts[b] ?? 0) * 1000) / 10}
                onChange={(c) => update({ discounts: { ...profile.discounts, [b]: c / 100 } })}
              />
            </View>
          ))}
        </View>
      )}

      {search.state === 'loading' && (
        <View style={styles.status}>
          <ActivityIndicator />
          <Text style={styles.statusText}>{search.step}</Text>
        </View>
      )}
      {search.state === 'error' && (
        <View style={styles.status}>
          <Text style={styles.error}>{search.message}</Text>
          <Pressable accessibilityRole="button" onPress={() => run(profile.fuel, profile.radiusKm)} style={styles.button}>
            <Text style={styles.buttonText}>Tentar outra vez</Text>
          </Pressable>
        </View>
      )}

      {best && nearest && (
        <View style={[styles.verdict, worthIt ? styles.verdictYes : styles.verdictNo]} aria-live="polite">
          {worthIt ? (
            <>
              <Text style={styles.verdictTitle}>Compensa: poupas {eur(best.savingVsNearest)}</Text>
              <Text style={styles.verdictBody}>
                {best.name} ({km(best.km)}) a {eurL(best.effectivePrice)}, já contando {eur(best.detourCost)} de combustível
                gasto no caminho, face ao mais próximo, {nearest.name} ({km(nearest.km)}).
              </Text>
            </>
          ) : (
            <>
              <Text style={styles.verdictTitle}>Não compensa o desvio</Text>
              <Text style={styles.verdictBody}>
                Abastece no mais próximo: {nearest.name} ({km(nearest.km)}), {eurL(nearest.effectivePrice)}.
                {!best.isNearest && ` A melhor alternativa poupa só ${eur(best.savingVsNearest)}.`}
              </Text>
            </>
          )}
        </View>
      )}
      {search.state === 'done' && search.estimated && (
        <Text style={styles.hint}>Serviço de rotas indisponível: distâncias estimadas (linha reta × 1,3).</Text>
      )}
    </View>
  );

  return (
    <View style={styles.screen}>
      <FlatList
        data={ranked.slice(0, 20)}
        keyExtractor={(s) => String(s.id)}
        ListHeaderComponent={header}
        contentContainerStyle={styles.content}
        refreshing={false}
        onRefresh={() => run(profile.fuel, profile.radiusKm)}
        renderItem={({ item, index }) => (
          <Pressable
            accessibilityRole="link"
            accessibilityHint="Abre o caminho no mapa"
            onPress={() => Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${item.lat},${item.lng}`)}
            style={styles.card}
          >
            <View style={styles.cardTop}>
              <Text style={styles.rank}>{index + 1}</Text>
              <BrandLogo brand={item.brand} />
              <View style={styles.grow}>
                <Text style={styles.name} numberOfLines={1}>{item.name}</Text>
                <Text style={styles.meta} numberOfLines={2}>
                  {item.brand} · {item.address || item.municipality}
                </Text>
              </View>
              <Text style={[styles.saving, item.savingVsNearest > 0.005 ? styles.pos : item.savingVsNearest < -0.005 ? styles.neg : null]}>
                {item.isNearest ? 'mais próximo' : signedEur(item.savingVsNearest)}
              </Text>
            </View>
            <Text style={styles.meta}>
              {km(item.km)} · {eurL(item.effectivePrice)}
              {item.effectivePrice !== item.pricePerLitre ? ` (afixado ${eurL(item.pricePerLitre)})` : ''} · desvio{' '}
              {eur(item.detourCost)} · total {eur(item.totalCost)}
            </Text>
            {item.breakEvenLitres !== null && (
              <Text style={styles.meta}>Compensa a partir de {Math.ceil(item.breakEvenLitres)} L</Text>
            )}
          </Pressable>
        )}
        ListFooterComponent={
          <Text style={styles.footer}>
            Preços: DGEG via API Aberta (api.apiaberta.pt){fuelInfo?.date ? `, ${fuelInfo.date}` : ''}. Rotas: OSRM · ©
            OpenStreetMap. Assume ida e volta a partir de onde estás. Toca num posto para abrir o caminho.
          </Text>
        }
      />
      <StatusBar style="dark" />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F6F7F9' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  grow: { flex: 1 },
  content: { padding: 16, paddingTop: 56, maxWidth: 640, width: '100%', alignSelf: 'center' },
  title: { fontSize: 34, fontWeight: '800', color: '#0B3D2E' },
  subtitle: { fontSize: 15, color: '#3D4A45', marginTop: 4, marginBottom: 12 },
  chips: { flexGrow: 0, marginBottom: 12 },
  chip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 16, backgroundColor: '#E4E8EC', marginRight: 8 },
  chipOn: { backgroundColor: '#0B3D2E' },
  chipText: { color: '#24302B', fontSize: 13 },
  chipTextOn: { color: '#fff', fontWeight: '600' },
  fields: { flexDirection: 'row', gap: 8 },
  field: { flex: 1, marginBottom: 8 },
  fieldLabel: { fontSize: 12, color: '#5A6661', marginBottom: 4 },
  fieldRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fff',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#D5DBE0',
    paddingHorizontal: 8,
  },
  input: { flex: 1, paddingVertical: 8, fontSize: 16, minWidth: 30 },
  suffix: { color: '#5A6661', fontSize: 12 },
  hint: { fontSize: 12, color: '#5A6661', marginBottom: 8 },
  link: { color: '#0B6E4F', fontWeight: '600', marginVertical: 8 },
  discounts: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 8 },
  discountField: { width: '31%' },
  status: { alignItems: 'center', padding: 16, gap: 8 },
  statusText: { color: '#3D4A45' },
  error: { color: '#A12622', textAlign: 'center' },
  button: { backgroundColor: '#0B3D2E', paddingHorizontal: 16, paddingVertical: 10, borderRadius: 8 },
  buttonText: { color: '#fff', fontWeight: '600' },
  verdict: { borderRadius: 12, padding: 14, marginVertical: 12 },
  verdictYes: { backgroundColor: '#D7F5E3' },
  verdictNo: { backgroundColor: '#FFF1D6' },
  verdictTitle: { fontSize: 18, fontWeight: '800', color: '#14231D', marginBottom: 4 },
  verdictBody: { fontSize: 14, color: '#24302B' },
  card: { backgroundColor: '#fff', borderRadius: 12, padding: 12, marginBottom: 8 },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 4 },
  logo: { width: 32, height: 32, borderRadius: 8 },
  logoTile: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#E4E8EC', alignItems: 'center', justifyContent: 'center' },
  logoImage: { width: 22, height: 22 },
  monogram: { alignItems: 'center', justifyContent: 'center' },
  monogramText: { color: '#fff', fontSize: 12, fontWeight: '800' },
  rank: { fontSize: 16, fontWeight: '800', color: '#8A9690', width: 22 },
  name: { fontSize: 15, fontWeight: '700', color: '#14231D' },
  meta: { fontSize: 12, color: '#5A6661' },
  saving: { fontSize: 14, fontWeight: '700', color: '#5A6661' },
  pos: { color: '#0B6E4F' },
  neg: { color: '#A12622' },
  footer: { fontSize: 11, color: '#7A8580', marginTop: 12, textAlign: 'center' },
});
