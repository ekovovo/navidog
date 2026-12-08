import type { TreeItem } from "nsh/base";
import { t } from "nsh/i18n";
import {
  connectedStatus,
  connections,
  databasesByConn,
  groups,
  objectsByScope,
  queryScopeKey,
  savedQueriesByScope,
  schemasByConnDb,
  scopeKey,
} from "../../stores/connections";
import { OBJECT_CATEGORIES, type NodeMeta } from "./navigatorTypes";

/** Lightweight 1-element placeholder so collapsed folder nodes keep their disclosure chevron without building deep subtrees. */
function lazyChild(parentId: string): TreeItem[] {
  return [{ id: `lazy:${parentId}`, label: "", disabled: true }];
}

/** Builds the virtualized Navigator tree items and populates the node metadata lookup map. */
export function buildNavigatorTree(
  filterText: string,
  metaMap: Map<string, NodeMeta>,
  expandedSet?: ReadonlySet<string>,
): TreeItem[] {
  metaMap.clear();
  const q = filterText.trim().toLowerCase();
  const isExpanded = (id: string) => !expandedSet || expandedSet.has(id);
  const allConns = connections();
  const allGroups = groups();
  const statusMap = connectedStatus();
  const dbsMap = databasesByConn();
  const scMap = schemasByConnDb();
  const objsMap = objectsByScope();
  const queriesMap = savedQueriesByScope();

  const buildConnItem = (conn: (typeof allConns)[number]): TreeItem | null => {
    const cid = conn.id;
    const isConn = Boolean(statusMap[cid]);
    const connNodeId = `conn:${cid}`;
    const connMatches = !q || conn.name.toLowerCase().includes(q);
    metaMap.set(connNodeId, {
      type: "connection",
      connectionId: cid,
      name: conn.name,
      dialect: conn.dialect,
      color: conn.color,
      connected: isConn,
    });

    // When not filtering and the connection node is collapsed, avoid constructing database/schema/object subtrees.
    if (!q && isConn && !isExpanded(connNodeId)) {
      return {
        id: connNodeId,
        label: conn.name,
        children: lazyChild(connNodeId),
      };
    }

    const dbs = dbsMap[cid] ?? [];
    const dbChildren: TreeItem[] = [];
    if (isConn) {
      for (const db of dbs) {
        const dbNodeId = `db:${cid}:${db.name}`;
        const dbMatches = connMatches || db.name.toLowerCase().includes(q);
        metaMap.set(dbNodeId, {
          type: "database",
          connectionId: cid,
          database: db.name,
          name: db.name,
        });

        if (!q && !isExpanded(dbNodeId)) {
          dbChildren.push({
            id: dbNodeId,
            label: db.name,
            children: lazyChild(dbNodeId),
          });
          continue;
        }

        const buildCategories = (schemaName: string | null): TreeItem[] => {
          const cats = OBJECT_CATEGORIES.filter((cat) => {
            if (conn.dialect === "sqlite") {
              return cat.kind === "table" || cat.kind === "view" || cat.kind === "trigger";
            }
            if (conn.dialect === "postgres") {
              return cat.kind !== "event";
            }
            return true;
          });

          const objectCats: TreeItem[] = [];
          for (const cat of cats) {
            const objs = objsMap[scopeKey(cid, db.name, schemaName, cat.kind)] ?? [];
            const catNodeId = `cat:${cid}:${db.name}:${schemaName ?? ""}:${cat.kind}`;
            metaMap.set(catNodeId, {
              type: "category",
              connectionId: cid,
              database: db.name,
              schema: schemaName ?? undefined,
              kind: cat.kind,
              name: cat.label(),
              count: objs.length,
            });

            if (!q && !isExpanded(catNodeId)) {
              objectCats.push({
                id: catNodeId,
                label: cat.label(),
                children: objs.length > 0 ? lazyChild(catNodeId) : [],
              });
              continue;
            }

            const filteredObjs = q
              ? objs.filter((o) => o.name.toLowerCase().includes(q))
              : objs;
            if (q && filteredObjs.length === 0 && !dbMatches) continue;

            objectCats.push({
              id: catNodeId,
              label: cat.label(),
              children: filteredObjs.map((obj) => {
                const objNodeId = `obj:${cid}:${db.name}:${schemaName ?? ""}:${cat.kind}:${obj.name}`;
                metaMap.set(objNodeId, {
                  type: "object",
                  connectionId: cid,
                  database: db.name,
                  schema: schemaName ?? undefined,
                  kind: cat.kind,
                  name: obj.name,
                });
                return { id: objNodeId, label: obj.name };
              }),
            });
          }

          // Saved `.sql` queries under this database/schema profile folder
          const savedQs = queriesMap[queryScopeKey(cid, db.name, schemaName)] ?? [];
          const qCatId = `qcat:${cid}:${db.name}:${schemaName ?? ""}`;
          metaMap.set(qCatId, {
            type: "queries-category",
            connectionId: cid,
            database: db.name,
            schema: schemaName ?? undefined,
            name: t("navigator.cat_queries"),
            count: savedQs.length,
          });
          if (!q && !isExpanded(qCatId)) {
            objectCats.push({
              id: qCatId,
              label: t("navigator.cat_queries"),
              children: savedQs.length > 0 ? lazyChild(qCatId) : [],
            });
          } else {
            const filteredQs = q
              ? savedQs.filter((item) => item.name.toLowerCase().includes(q))
              : savedQs;
            if (!q || filteredQs.length > 0 || dbMatches) {
              objectCats.push({
                id: qCatId,
                label: t("navigator.cat_queries"),
                children: filteredQs.map((qf) => {
                  const qNodeId = `qfile:${cid}:${db.name}:${schemaName ?? ""}:${qf.name}`;
                  metaMap.set(qNodeId, {
                    type: "saved-query",
                    connectionId: cid,
                    database: db.name,
                    schema: schemaName ?? undefined,
                    name: qf.name,
                  });
                  return { id: qNodeId, label: qf.name };
                }),
              });
            }
          }

          return objectCats;
        };

        if (conn.dialect === "postgres") {
          const loadedSchemas = scMap[`${cid}::${db.name}`];
          const schemas = loadedSchemas ?? (q ? [] : [{ name: "public" }]);
          const schemaItems: TreeItem[] = [];
          for (const sc of schemas) {
            const scNodeId = `sc:${cid}:${db.name}:${sc.name}`;
            metaMap.set(scNodeId, {
              type: "schema",
              connectionId: cid,
              database: db.name,
              schema: sc.name,
              name: sc.name,
            });
            if (!q && !isExpanded(scNodeId)) {
              schemaItems.push({
                id: scNodeId,
                label: sc.name,
                children: lazyChild(scNodeId),
              });
              continue;
            }
            const cats = buildCategories(sc.name);
            if (q && cats.length === 0 && !dbMatches && !sc.name.toLowerCase().includes(q)) {
              continue;
            }
            schemaItems.push({
              id: scNodeId,
              label: sc.name,
              children: cats,
            });
          }
          if (q && schemaItems.length === 0 && !dbMatches) continue;
          dbChildren.push({
            id: dbNodeId,
            label: db.name,
            children: schemaItems,
          });
          continue;
        }

        const cats = buildCategories(db.name);
        if (q && cats.length === 0 && !dbMatches) continue;
        dbChildren.push({
          id: dbNodeId,
          label: db.name,
          children: cats,
        });
      }
    }

    if (q && !connMatches && dbChildren.length === 0) {
      return null;
    }

    return {
      id: connNodeId,
      label: conn.name,
      children:
        dbChildren.length > 0
          ? dbChildren
          : [
              {
                id: `placeholder:${cid}`,
                label: isConn ? t("app.loading") : t("navigator.action_open_conn"),
                disabled: true,
              },
            ],
    };
  };

  const groupById = new Map(allGroups.map((g) => [g.id, g]));

  const buildGroupItem = (
    grp: (typeof allGroups)[number],
    visited: Set<string>,
  ): TreeItem => {
    const nextVisited = new Set(visited);
    nextVisited.add(grp.id);
    const childGroups = allGroups
      .filter((g) => g.parentId === grp.id && !nextVisited.has(g.id))
      .map((child) => buildGroupItem(child, nextVisited));
    const grpConns = allConns
      .filter((c) => c.groupId === grp.id)
      .filter((c) => !q || c.name.toLowerCase().includes(q) || Boolean(statusMap[c.id]))
      .map(buildConnItem)
      .filter((item): item is TreeItem => item !== null);
    const grpId = `grp:${grp.id}`;
    metaMap.set(grpId, {
      type: "group",
      groupId: grp.id,
      name: grp.name,
      count: childGroups.length + grpConns.length,
    });
    return { id: grpId, label: grp.name, children: [...childGroups, ...grpConns] };
  };

  const items: TreeItem[] = [];
  for (const grp of allGroups) {
    if (!grp.parentId || !groupById.has(grp.parentId)) {
      items.push(buildGroupItem(grp, new Set()));
    }
  }

  const ungrouped = allConns.filter((c) => !c.groupId || !groupById.has(c.groupId));
  for (const conn of ungrouped) {
    if (q && !conn.name.toLowerCase().includes(q) && !statusMap[conn.id]) continue;
    const item = buildConnItem(conn);
    if (item) items.push(item);
  }
  return items;
}
