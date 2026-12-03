// app/orders/index.tsx
import { FlashList } from "@shopify/flash-list";
import { router, useFocusEffect } from "expo-router";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import ShoppingBag from "lucide-react-native/icons/shopping-bag";
import Wallet from "lucide-react-native/icons/wallet";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from "react-native";

import { AddButton, C, Empty, Page, SearchBox, money } from "../../components/ui";
import { getOrders } from "../../services/order.service";
import { formatDateShort } from "../../utils/format";

const UI = {
  background: "#EEF1F5",
  white: "#FFFFFF",
  dark: "#1E293B",
  muted: "#8490A3",
  border: "#D8DEE8",
  primary: C.primary,
  green: "#15803D",
  red: "#DC2626",
  orange: "#D97706",
};

interface OrderListItemProps {
  order: any;
  isLast: boolean;
  onPress: () => void;
}

export const OrderListItem = memo(function OrderListItem({
  order,
  isLast,
  onPress,
}: OrderListItemProps) {
  // Angka sudah dihitung di service:
  // - order reguler / pembelian paket  -> total order itu sendiri
  // - order pemakaian kuota member     -> tagihan order pembelian paket
  const isQuota = Boolean(order.is_quota_order);
  const total = Math.max(0, Number(order.total) || 0);
  const paid = Math.max(0, Number(order.paid) || 0);
  const remaining = Math.max(0, Number(order.remaining ?? total - paid) || 0);

  const paymentStatus = remaining <= 0 ? "paid" : paid > 0 ? "partial" : "unpaid";

  const paymentLabel =
    paymentStatus === "paid"
      ? "LUNAS ✓"
      : paymentStatus === "partial"
        ? `SEBAGIAN • Sisa ${money(remaining)}`
        : `BELUM LUNAS • Sisa ${money(remaining)}`;

  const paymentColor =
    paymentStatus === "paid"
      ? UI.green
      : paymentStatus === "partial"
        ? UI.orange
        : UI.red;

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.itemCard,
        pressed && styles.itemCardPressed,
        isLast && styles.itemCardLast,
      ]}
    >
      <View style={styles.itemTopRow}>
        <View style={styles.itemIcon}>
          <ShoppingBag size={19} color={UI.primary} />
        </View>

        <View style={{ flex: 1 }}>
          <View style={styles.itemHeaderLine}>
            <Text style={styles.orderNumber}>{order.order_number}</Text>
            <Text style={styles.orderDate}>{formatDateShort(order.order_date)}</Text>
          </View>
          <Text numberOfLines={1} style={styles.customerName}>
            {order.customer_name}
          </Text>
        </View>

        <ChevronRight size={18} color={UI.muted} />
      </View>

      <View style={styles.itemMetaRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.totalText}>Total Tagihan: {money(total)}</Text>
          {isQuota ? (
            <Text style={styles.memberDiscountText}>
              Tagihan Paket Member
              {order.package_order_number ? ` · ${order.package_order_number}` : ""}
            </Text>
          ) : (
            Number(order.member_discount) > 0 && (
              <Text style={styles.memberDiscountText}>
                Potongan Member {money(order.member_discount)}
              </Text>
            )
          )}
        </View>
      </View>

      <View style={styles.paymentFooter}>
        <View style={styles.paymentLabelRow}>
          <Wallet size={13} color={UI.muted} />
          <Text style={styles.paymentLabel}>
            {isQuota ? "Status Bayar Paket:" : "Status Bayar Order:"}
          </Text>
        </View>
        <Text
          numberOfLines={2}
          style={[
            styles.paymentValue,
            { color: paymentColor, flexShrink: 1, textAlign: "right" },
          ]}
        >
          {paymentLabel}
        </Text>
      </View>

      <View style={styles.paymentBreakdown}>
        <Text style={styles.paymentDetail}>Sudah dibayar: {money(paid)}</Text>
        <Text style={styles.paymentDetail}>Sisa tagihan: {money(remaining)}</Text>
      </View>
    </Pressable>
  );
});

export default function Orders() {
  const [rows, setRows] = useState<any[]>([]);
  const [q, setQ] = useState("");
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const isMounted = useRef(true);
  const queryRef = useRef(q);
  const hasLoadedOnce = useRef(false);
  const requestIdRef = useRef(0);

  useEffect(() => {
    queryRef.current = q;
  }, [q]);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  const fetchOrders = useCallback(
    async (searchValue: string) => {
      const requestId = ++requestIdRef.current;

      if (!hasLoadedOnce.current) {
        setInitialLoading(true);
      } else {
        setRefreshing(true);
      }

      try {
        const data = await getOrders({
          search: searchValue.trim(),
          limit: 100,
        });
        // Abaikan respons lama yang datang terlambat
        if (!isMounted.current || requestId !== requestIdRef.current) return;
        setRows(Array.isArray(data) ? data : []);
        hasLoadedOnce.current = true;
      } catch (err: any) {
        if (!isMounted.current || requestId !== requestIdRef.current) return;
        Alert.alert("Gagal", err?.message || "Gagal memuat data pesanan.");
      } finally {
        if (isMounted.current && requestId === requestIdRef.current) {
          setInitialLoading(false);
          setRefreshing(false);
        }
      }
    },
    [],
  );

  // Muat ulang saat layar kembali fokus (mis. setelah catat pembayaran)
  useFocusEffect(
    useCallback(() => {
      fetchOrders(queryRef.current);
    }, [fetchOrders]),
  );


  // Debounce saat mengetik kata kunci pencarian
  useEffect(() => {
    if (!hasLoadedOnce.current) return;
    const timer = setTimeout(() => {
      fetchOrders(q);
    }, 250);
    return () => clearTimeout(timer);
  }, [q, fetchOrders]);

  const handleOpenCreate = useCallback(() => router.push("/orders/create"), []);
  const keyExtractor = useCallback((item: any) => String(item.id), []);
  const renderOrderItem = useCallback(
    ({ item, index }: { item: any; index: number }) => (
      <OrderListItem
        order={item}
        isLast={index === rows.length - 1}
        onPress={() => router.push(`/orders/${item.id}`)}
      />
    ),
    [rows.length],
  );

  const isFiltering = Boolean(q.trim());

  return (
    <Page
      title="Riwayat Pesanan"
      subtitle="Kelola pesanan, cetak struk, label & WhatsApp"
      scroll={false}
      right={<AddButton title="Buat order" onPress={handleOpenCreate} />}
    >
      <View style={styles.searchCard}>
        <SearchBox
          value={q}
          onChangeText={setQ}
          placeholder="Cari nomor order atau pelanggan..."
        />
      </View>

      <View style={styles.listHeaderRow}>
        <Text style={styles.listTitle}>Daftar Pesanan</Text>
        <Text style={styles.listCount}>
          {refreshing ? "Memperbarui..." : `${rows.length} Pesanan`}
        </Text>
      </View>

      {initialLoading ? (
        <View style={styles.spinnerBox}>
          <ActivityIndicator size="large" color={UI.primary} />
          <Text style={styles.spinnerText}>Memuat pesanan...</Text>
        </View>
      ) : rows.length === 0 ? (
        <Empty
          title={isFiltering ? "Pesanan tidak ditemukan" : "Belum ada pesanan"}
          desc={
            isFiltering
              ? "Coba ubah kata kunci pencarian."
              : "Buat pesanan pertama dari pelanggan kamu."
          }
        />
      ) : (
        <View style={styles.listCard}>
          <FlashList
            data={rows}
            renderItem={renderOrderItem}
            keyExtractor={keyExtractor}
            showsVerticalScrollIndicator={false}
            refreshing={refreshing}
            onRefresh={() => fetchOrders(queryRef.current)}
            keyboardShouldPersistTaps="handled"
          />
        </View>
      )}
    </Page>
  );
}

const styles = StyleSheet.create({
  searchCard: {
    backgroundColor: UI.white,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: UI.border,
    padding: 2,
  },
  listHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 10,
  },
  listTitle: {
    fontSize: 13,
    fontWeight: "900",
    color: UI.dark,
  },
  listCount: {
    fontSize: 11,
    color: UI.muted,
    fontWeight: "700",
  },
  spinnerBox: {
    padding: 35,
    alignItems: "center",
  },
  spinnerText: {
    fontSize: 11,
    color: UI.muted,
    marginTop: 10,
  },
  listCard: {
    flex: 1,
    backgroundColor: UI.white,
    borderWidth: 1,
    borderColor: UI.border,
    borderRadius: 8,
    overflow: "hidden",
    marginBottom: 16,
  },
  itemCard: {
    backgroundColor: UI.white,
    padding: 15,
    borderBottomWidth: 1,
    borderBottomColor: "#E2E8F0",
  },
  itemCardLast: {
    borderBottomWidth: 0,
  },
  itemCardPressed: {
    backgroundColor: "#E5EAF1",
  },
  itemTopRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  itemIcon: {
    width: 42,
    height: 42,
    borderRadius: 6,
    backgroundColor: UI.background,
    borderWidth: 1,
    borderColor: UI.border,
    alignItems: "center",
    justifyContent: "center",
  },
  itemHeaderLine: {
    flexDirection: "row",
    justifyContent: "space-between",
  },
  orderNumber: {
    fontSize: 13,
    fontWeight: "900",
    color: UI.dark,
  },
  orderDate: {
    fontSize: 10,
    color: UI.muted,
  },
  customerName: {
    fontSize: 12,
    color: UI.dark,
    fontWeight: "700",
    marginTop: 2,
  },
  itemMetaRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 12,
    gap: 10,
  },
  totalText: {
    fontSize: 14,
    fontWeight: "900",
    color: UI.primary,
  },
  memberDiscountText: {
    fontSize: 9,
    color: UI.green,
    fontWeight: "700",
    marginTop: 3,
  },
  paymentFooter: {
    backgroundColor: UI.background,
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginTop: 10,
    borderRadius: 5,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  paymentLabelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  paymentLabel: {
    fontSize: 10,
    color: UI.muted,
    fontWeight: "700",
  },
  paymentValue: {
    fontSize: 11,
    fontWeight: "900",
  },
  paymentBreakdown: {
    flexDirection: "row",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 6,
  },
  paymentDetail: {
    fontSize: 10,
    color: UI.muted,
    fontWeight: "600",
  },
});