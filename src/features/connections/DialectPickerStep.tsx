import { Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { t } from "nsh/i18n";
import { Icon, type IconName } from "../../components";
import type { Dialect } from "../../lib/native";

export interface DialectMeta {
  value: Dialect;
  label: string;
  subtitle: string;
  defaultPort: number;
  defaultUser: string;
  icon: IconName;
  tileBg: string;
}

export const DIALECTS: DialectMeta[] = [
  {
    value: "postgres",
    label: "PostgreSQL",
    subtitle: "TCP · Port 5432",
    defaultPort: 5432,
    defaultUser: "postgres",
    icon: "postgres",
    tileBg: "#336791",
  },
  {
    value: "mysql",
    label: "MySQL",
    subtitle: "TCP · Port 3306",
    defaultPort: 3306,
    defaultUser: "root",
    icon: "mysql",
    tileBg: "#00758F",
  },
  {
    value: "mariadb",
    label: "MariaDB",
    subtitle: "TCP · Port 3306",
    defaultPort: 3306,
    defaultUser: "root",
    icon: "database",
    tileBg: "#B36A4C",
  },
  {
    value: "sqlite",
    label: "SQLite",
    subtitle: "Local database file",
    defaultPort: 0,
    defaultUser: "",
    icon: "sqlite",
    tileBg: "#0A84FF",
  },
];

export interface DialectPickerStepProps {
  selected: Dialect;
  onSelect: (dialect: Dialect) => void;
  onConfirm: (dialect: Dialect) => void;
}

/** Step 1 of Navicat-style New Connection wizard: pick the database engine before entering details. */
export function DialectPickerStep(props: DialectPickerStepProps) {
  let lastTapDialect: Dialect | null = null;
  let lastTapAt = 0;

  const handlePress = (dialect: Dialect) => {
    const now = Date.now();
    if (lastTapDialect === dialect && now - lastTapAt < 400) {
      props.onSelect(dialect);
      props.onConfirm(dialect);
      lastTapDialect = null;
      return;
    }
    lastTapDialect = dialect;
    lastTapAt = now;
    props.onSelect(dialect);
  };

  return (
    <View class="gap-4">
      <View class="gap-1">
        <Text class="text-[13px] font-semibold text-foreground">
          {t("connection.select_dialect")}
        </Text>
        <Text class="text-xs text-muted-foreground">
          {t("app.welcome_subtitle")}
        </Text>
      </View>

      <View class="flex-row flex-wrap gap-3">
        {DIALECTS.map((d) => {
          const active = () => props.selected === d.value;
          return (
            <BaseButton
              onPress={() => handlePress(d.value)}
              accessibilityLabel={d.label}
              class={`w-[48%] flex-row items-center gap-3 border p-3.5 transition-all duration-120 ${
                active()
                  ? "border-primary bg-primary/10 shadow-xs"
                  : "border-border bg-card hover:bg-accent/50"
              }`}
              style={{ borderRadius: 11, borderCurve: "continuous" }}
            >
              <View
                class="size-10 shrink-0 items-center justify-center"
                style={{
                  backgroundColor: d.tileBg,
                  borderRadius: 9,
                  borderCurve: "continuous",
                }}
              >
                <Icon name={d.icon} size={20} color="#FFFFFF" strokeWidth={1.85} />
              </View>
              <View class="min-w-0 flex-1 gap-0.5">
                <Text
                  class={`text-[13px] ${
                    active() ? "font-semibold text-primary" : "font-medium text-foreground"
                  }`}
                >
                  {d.label}
                </Text>
                <Text class="text-[11px] text-muted-foreground">{d.subtitle}</Text>
              </View>
              <If when={active()}>
                <Icon name="check" size={14} tone="primary" />
              </If>
            </BaseButton>
          );
        })}
      </View>
    </View>
  );
}
