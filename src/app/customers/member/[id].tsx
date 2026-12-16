import React, { useCallback, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import Award from "lucide-react-native/icons/award";
import CalendarDays from "lucide-react-native/icons/calendar-days";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Package from "lucide-react-native/icons/package";
import Phone from "lucide-react-native/icons/phone";
import Printer from "lucide-react-native/icons/printer";
import ReceiptText from "lucide-react-native/icons/receipt-text";

import { Page, money } from "../../../components/ui";
import {
  MemberService,
  type SubscriptionDetailData,
} from "../../../services/member.service";
import { PrintService } from "../../../services/print.service";
import { formatDateMedium, formatDateShort } from "../../../utils/format";

const BOXES_PER_PAGE = 15;

const C = {
  primary: "#3159C9",
  primaryLight: "#E7EDFF",
  background: "#EEF1F5",
  white: "#FFFFFF",
  text: "#263244",
  muted: "#8490A3",
  border: "#D8DEE8",
  green: "#15803D",
  greenLight: "#DCFCE7",
  amber: "#B45309",
  amberLight: "#FEF3C7",
  red: "#D34B55",
  redLight: "#FEE2E2",
};

const statusInfo = (status: string) => {
  switch (status) {
    case "active":
      return { label: "Aktif", color: C.green, background: C.greenLight };
    case "used_up":
      return { label: "Kuota Habis", color: C.amber, background: C.amberLight };
    default:
      return { label: "Dibatalkan", color: C.red, background: C.redLight };
  }
};

export default function MemberDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();

  const [detail, setDetail] = useState<SubscriptionDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [printing, setPrinting] = useState(false);
  const [selectedPage, setSelectedPage] = useState(1);

  const load = useCallback(async () => {
    const subscriptionId = Number(id);
    if (!Number.isFinite(subscriptionId) || subscriptionId <= 0) {
      setDetail(null);
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      const res = await MemberService.getSubscriptionDetail(subscriptionId);
      setDetail(res);
      if (res) {
        const pages = Math.max(1, Math.ceil(res.usages.length / BOXES_PER_PAGE));
        setSelectedPage((prev) => Math.min(prev, pages));
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Gagal memuat detail member.";
      Alert.alert("Gagal", msg);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const subscription = detail?.subscription ?? null;
  const usages = useMemo(() => detail?.usages ?? [], [detail?.usages]);

  const totalPages = Math.max(1, Math.ceil(usages.length / BOXES_PER_PAGE));
  const startIndex = (selectedPage - 1) * BOXES_PER_PAGE;
  const pageSlots = useMemo(
    () =>
      Array.from({ length: BOXES_PER_PAGE }, (_, i) => ({
        slotNumber: startIndex + i + 1,
        usage: usages[startIndex + i] ?? null,
      })),
    [startIndex, usages],
  );

  const handlePrintCard = async () => {
    if (!subscription || printing) return;
    try {
      setPrinting(true);
      await PrintService.printMemberCard(subscription.id, selectedPage);
      await load();
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Gagal mencetak kartu member.";
      Alert.alert("Gagal Cetak Kartu", msg);
    } finally {
      setPrinting(false);
    }
  };

  if (loading) {
    return (
      <Page title="Detail Member" subtitle="Memuat kartu langganan...">
        <View style={styles.centerState}>
          <ActivityIndicator size="large" color={C.primary} />
          <Text style={styles.stateText}>Mengambil data member...</Text>
        </View>
      </Page>
    );
  }

  if (!subscription) {
    return (
      <Page title="Detail Member" subtitle="Data tidak ditemukan">
        <View style={styles.card}>
          <Text style={styles.emptyTitle}>Kartu member tidak ditemukan</Text>
          <Text style={styles.stateText}>
            Kartu langganan ini mungkin sudah dihapus atau ID tidak valid.
          </Text>
          <Pressable onPress={() => router.back()} style={styles.backBtn}>
            <ArrowLeft size={16} color={C.white} />
            <Text style={styles.backBtnText}>Kembali</Text>
          </Pressable>
        </View>
      </Page>
    );
  }

  const badge = statusInfo(subscription.status);
  const used = Math.max(0, subscription.used_kg);
  const remaining = Math.max(0, subscription.remaining_kg);
  const progress =
    subscription.quota_kg > 0
      ? Math.min(100, (used / subscription.quota_kg) * 100)
      : 0;

  return (
    <Page title="Detail Member" subtitle={subscription.member_no}>
      {/* IDENTITAS MEMBER */}
      <View style={styles.card}>
        <View style={styles.headerRow}>
          <View style={styles.iconBox}>
            <Award size={22} color={C.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.customerName}>{subscription.customer_name}</Text>
            <Text style={styles.memberNo}>{subscription.member_no}</Text>
          </View>
          <View style={[styles.statusBadge, { backgroundColor: badge.background }]}>
            <Text style={[styles.statusText, { color: badge.color }]}>
              {badge.label}
            </Text>
          </View>
        </View>

        <View style={styles.metaGrid}>
          {subscription.customer_phone ? (
            <View style={styles.metaItem}>
              <Phone size={14} color={C.muted} />
              <Text style={styles.metaText}>{subscription.customer_phone}</Text>
            </View>
          ) : null}
          <View style={styles.metaItem}>
            <Package size={14} color={C.muted} />
            <Text style={styles.metaText}>
              {subscription.package_name} ({subscription.package_type})
            </Text>
          </View>
          <View style={styles.metaItem}>
            <CalendarDays size={14} color={C.muted} />
            <Text style={styles.metaText}>
              Berlaku sejak {formatDateMedium(subscription.start_date)}
            </Text>
          </View>
        </View>

        <View style={styles.priceRow}>
          <Text style={styles.priceLabel}>Harga Paket</Text>
          <Text style={styles.priceValue}>{money(subscription.price_paid)}</Text>
        </View>
        {subscription.card_printed_at ? (
          <View style={styles.printedRow}>
            <Text style={styles.printedLabel}>Terakhir dicetak</Text>
            <Text style={styles.printedValue}>
              {formatDateMedium(subscription.card_printed_at)}
            </Text>
          </View>
        ) : null}
      </View>

      {/* RINGKASAN KUOTA PAKET */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>KUOTA PAKET TERPAKAI</Text>
        <View style={styles.quotaRow}>
          <View style={styles.quotaBox}>
            <Text style={styles.quotaLabel}>Total Kuota</Text>
            <Text style={styles.quotaValue}>{subscription.quota_kg} KG</Text>
          </View>
          <View style={styles.quotaBox}>
            <Text style={styles.quotaLabel}>Terpakai</Text>
            <Text style={styles.quotaValue}>{used} KG</Text>
          </View>
          <View style={[styles.quotaBox, styles.quotaBoxHighlight]}>
            <Text style={[styles.quotaLabel, { color: C.primary }]}>Sisa Paket</Text>
            <Text style={[styles.quotaValue, { color: C.primary }]}>
              {remaining} KG
            </Text>
          </View>
        </View>

        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${progress}%` }]} />
        </View>
        <Text style={styles.progressCaption}>
          {Math.round(progress)}% kuota terpakai ({usages.length} kali transaksi)
        </Text>
      </View>

      {/* KARTU MEMBER & CETAK */}
      <View style={styles.card}>
        <View style={styles.cardHeaderRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.sectionTitle}>KARTU MEMBER (15 KOTAK / HALAMAN)</Text>
            <Text style={styles.helperText}>
              Sesuai format cetak kartu member PrintService
            </Text>
          </View>
          <Text style={styles.pageBadge}>
            Hal. {selectedPage}/{totalPages}
          </Text>
        </View>

        {totalPages > 1 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.pageTabs}
          >
            {Array.from({ length: totalPages }, (_, idx) => idx + 1).map((pg) => {
              const active = pg === selectedPage;
              return (
                <Pressable
                  key={pg}
                  onPress={() => setSelectedPage(pg)}
                  style={[styles.pageTab, active && styles.pageTabActive]}
                >
                  <Text
                    style={[
                      styles.pageTabText,
                      active && styles.pageTabTextActive,
                    ]}
                  >
                    Halaman {pg}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        <View style={styles.slotsGrid}>
          {pageSlots.map(({ slotNumber, usage }) =>
            usage ? (
              <View key={slotNumber} style={[styles.slotBox, styles.slotFilled]}>
                <Text style={styles.slotNumFilled}>#{slotNumber} ✓</Text>
                <Text style={styles.slotDate}>
                  {formatDateShort(usage.used_at)}
                </Text>
                <Text style={styles.slotKg}>{usage.kg_used} KG</Text>
              </View>
            ) : (
              <View key={slotNumber} style={[styles.slotBox, styles.slotEmpty]}>
                <Text style={styles.slotNumEmpty}>{slotNumber}</Text>
                <Text style={styles.slotPlaceholder}>.. KG</Text>
              </View>
            ),
          )}
        </View>

        <Pressable
          onPress={handlePrintCard}
          disabled={printing}
          style={({ pressed }) => [
            styles.printButton,
            pressed && styles.printButtonPressed,
            printing && styles.printButtonDisabled,
          ]}
        >
          {printing ? (
            <ActivityIndicator size="small" color={C.white} />
          ) : (
            <Printer size={18} color={C.white} />
          )}
          <Text style={styles.printButtonText}>
            {printing
              ? "Menyiapkan Cetakan..."
              : `Cetak Kartu Member (Hal. ${selectedPage})`}
          </Text>
        </Pressable>
      </View>

      {/* RIWAYAT PEMAKAIAN ORDER */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>RIWAYAT PEMAKAIAN PAKET</Text>
        {usages.length === 0 ? (
          <Text style={styles.helperText}>
            Belum ada pemakaian kuota pada kartu member ini.
          </Text>
        ) : (
          usages.map((usage, idx) => (
            <Pressable
              key={usage.id}
              onPress={() => {
                if (usage.order_id) {
                  router.push(`/orders/${usage.order_id}`);
                }
              }}
              style={({ pressed }) => [
                styles.usageRow,
                idx > 0 && styles.usageRowBorder,
                pressed && styles.usageRowPressed,
              ]}
            >
              <View style={styles.usageIcon}>
                <ReceiptText size={16} color={C.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.usageOrder}>
                  Slot #{idx + 1} · {usage.order_number || `Order #${usage.order_id}`}
                </Text>
                <Text style={styles.usageDate}>
                  {formatDateMedium(usage.used_at)}
                </Text>
              </View>
              <Text style={styles.usageKg}>-{usage.kg_used} KG</Text>
              <ChevronRight size={16} color={C.muted} />
            </Pressable>
          ))
        )}
      </View>
    </Page>
  );
}

const styles = StyleSheet.create({
  centerState: {
    alignItems: "center",
    paddingVertical: 48,
    gap: 10,
  },
  stateText: {
    color: C.muted,
    fontSize: 13,
  },
  emptyTitle: {
    color: C.text,
    fontSize: 15,
    fontWeight: "800",
    marginBottom: 6,
  },
  backBtn: {
    marginTop: 14,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
    backgroundColor: C.primary,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
  },
  backBtnText: {
    color: C.white,
    fontSize: 13,
    fontWeight: "700",
  },
  card: {
    backgroundColor: C.white,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: C.border,
    padding: 15,
    marginBottom: 14,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  iconBox: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: C.primaryLight,
    alignItems: "center",
    justifyContent: "center",
  },
  customerName: {
    color: C.text,
    fontSize: 16,
    fontWeight: "800",
  },
  memberNo: {
    color: C.muted,
    fontSize: 12,
    marginTop: 2,
  },
  statusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  statusText: {
    fontSize: 11,
    fontWeight: "800",
  },
  metaGrid: {
    marginTop: 14,
    gap: 8,
    backgroundColor: "#F6F8FC",
    borderRadius: 11,
    padding: 12,
  },
  metaItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  metaText: {
    color: C.text,
    fontSize: 12,
    fontWeight: "600",
  },
  priceRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: C.border,
  },
  priceLabel: {
    color: C.muted,
    fontSize: 12,
  },
  priceValue: {
    color: C.text,
    fontSize: 14,
    fontWeight: "800",
  },
  printedRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 6,
  },
  printedLabel: {
    color: C.muted,
    fontSize: 11,
  },
  printedValue: {
    color: C.green,
    fontSize: 11,
    fontWeight: "700",
  },
  sectionTitle: {
    color: C.muted,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.7,
    marginBottom: 10,
  },
  quotaRow: {
    flexDirection: "row",
    gap: 8,
  },
  quotaBox: {
    flex: 1,
    backgroundColor: "#F6F8FC",
    borderRadius: 10,
    padding: 10,
  },
  quotaBoxHighlight: {
    backgroundColor: C.primaryLight,
  },
  quotaLabel: {
    color: C.muted,
    fontSize: 10,
    fontWeight: "600",
  },
  quotaValue: {
    color: C.text,
    fontSize: 15,
    fontWeight: "800",
    marginTop: 4,
  },
  progressTrack: {
    height: 8,
    backgroundColor: "#E9EDF3",
    borderRadius: 10,
    overflow: "hidden",
    marginTop: 12,
  },
  progressFill: {
    height: "100%",
    backgroundColor: C.primary,
    borderRadius: 10,
  },
  progressCaption: {
    color: C.muted,
    fontSize: 11,
    marginTop: 7,
  },
  cardHeaderRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 8,
  },
  helperText: {
    color: C.muted,
    fontSize: 11,
    marginTop: -6,
  },
  pageBadge: {
    backgroundColor: C.primaryLight,
    color: C.primary,
    fontSize: 11,
    fontWeight: "800",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 7,
  },
  pageTabs: {
    gap: 8,
    marginTop: 4,
    marginBottom: 10,
  },
  pageTab: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: C.border,
    backgroundColor: C.white,
  },
  pageTabActive: {
    backgroundColor: C.primary,
    borderColor: C.primary,
  },
  pageTabText: {
    fontSize: 12,
    fontWeight: "700",
    color: C.text,
  },
  pageTabTextActive: {
    color: C.white,
  },
  slotsGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 6,
  },
  slotBox: {
    width: "31%",
    minHeight: 58,
    borderRadius: 9,
    borderWidth: 1,
    padding: 7,
    alignItems: "center",
    justifyContent: "center",
  },
  slotFilled: {
    borderColor: C.primary,
    backgroundColor: "#EEF4FF",
  },
  slotEmpty: {
    borderColor: "#CBD5E1",
    borderStyle: "dashed",
    backgroundColor: C.white,
  },
  slotNumFilled: {
    fontSize: 10,
    fontWeight: "800",
    color: C.primary,
  },
  slotDate: {
    fontSize: 9,
    color: C.muted,
    marginTop: 2,
  },
  slotKg: {
    fontSize: 11,
    fontWeight: "800",
    color: C.text,
    marginTop: 2,
  },
  slotNumEmpty: {
    fontSize: 11,
    fontWeight: "700",
    color: C.muted,
  },
  slotPlaceholder: {
    fontSize: 10,
    color: "#CBD5E1",
    marginTop: 2,
  },
  printButton: {
    marginTop: 14,
    backgroundColor: C.primary,
    borderRadius: 11,
    paddingVertical: 13,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  printButtonPressed: {
    opacity: 0.88,
  },
  printButtonDisabled: {
    opacity: 0.65,
  },
  printButtonText: {
    color: C.white,
    fontSize: 13,
    fontWeight: "800",
  },
  usageRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 10,
  },
  usageRowBorder: {
    borderTopWidth: 1,
    borderTopColor: C.border,
  },
  usageRowPressed: {
    opacity: 0.75,
  },
  usageIcon: {
    width: 34,
    height: 34,
    borderRadius: 9,
    backgroundColor: C.primaryLight,
    alignItems: "center",
    justifyContent: "center",
  },
  usageOrder: {
    color: C.text,
    fontSize: 13,
    fontWeight: "700",
  },
  usageDate: {
    color: C.muted,
    fontSize: 11,
    marginTop: 2,
  },
  usageKg: {
    color: C.primary,
    fontSize: 13,
    fontWeight: "800",
  },
});
