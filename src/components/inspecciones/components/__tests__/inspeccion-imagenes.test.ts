import { describe, it, expect, vi, beforeEach } from "vitest";

type Imagen = { id: string; respuestaId: string; r2Key: string; orden: number };

const { db, uploadFileToR2, deleteFileFromR2 } = vi.hoisted(() => ({
  db: { imagenes: [] as Imagen[] },
  uploadFileToR2: vi.fn(),
  deleteFileFromR2: vi.fn(async () => {}),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  dbLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/rbac/require", () => ({
  requirePermission: vi.fn(async () => ({ id: "u1", role: { name: "admin", permissions: [] } })),
}));
vi.mock("@/lib/r2-upload", () => ({ uploadFileToR2, deleteFileFromR2 }));
vi.mock("@/lib/db", () => ({
  default: {
    inspeccionFormulario: { findUnique: async () => ({ estado: "borrador" }) },
    inspeccionRespuesta: { upsert: async () => ({ id: "r1", imagenes: [...db.imagenes] }) },
    inspeccionRespuestaImagen: {
      create: async ({ data }: { data: Imagen }) => {
        db.imagenes.push(data);
        return data;
      },
      findUnique: async ({ where }: { where: { id: string } }) => {
        const imagen = db.imagenes.find((i) => i.id === where.id);
        return imagen ? { ...imagen, respuesta: { formularioId: "f1" } } : null;
      },
      deleteMany: async ({ where }: { where: { id: string } }) => {
        db.imagenes = db.imagenes.filter((i) => i.id !== where.id);
      },
      count: async ({ where }: { where: { r2Key: string } }) =>
        db.imagenes.filter((i) => i.r2Key === where.r2Key).length,
    },
  },
}));

import { deleteImagenRespuesta, uploadImagenRespuesta } from "../inspeccion-actions";

function subir(imagenId: string = crypto.randomUUID()) {
  const formData = new FormData();
  formData.set("formularioId", "f1");
  formData.set("preguntaId", "p1");
  formData.set("imagenId", imagenId);
  formData.set("file", new File(["x"], "foto.jpg", { type: "image/jpeg" }));
  return uploadImagenRespuesta(formData);
}

function idDe(resultado: Awaited<ReturnType<typeof subir>>) {
  if (!resultado.success) throw new Error(resultado.error);
  return resultado.id;
}

beforeEach(() => {
  db.imagenes = [];
  vi.clearAllMocks();
});

describe("fotos de una respuesta de inspección", () => {
  it("borrar una foto y subir otra no pisa el archivo de las que quedan", async () => {
    const primera = idDe(await subir());
    await subir();
    await deleteImagenRespuesta(primera);
    await subir();

    expect(db.imagenes).toHaveLength(2);
    expect(new Set(db.imagenes.map((i) => i.r2Key)).size).toBe(2);
    expect(db.imagenes.map((i) => i.orden)).toEqual([2, 3]);
  });

  it("reintentar la misma subida no guarda la foto dos veces", async () => {
    const id = crypto.randomUUID();
    await subir(id);
    await expect(subir(id)).resolves.toMatchObject({ success: true, id });
    expect(db.imagenes).toHaveLength(1);
  });

  it("avisa cuando la pregunta ya tiene el máximo de fotos", async () => {
    await subir();
    await subir();
    await subir();
    await expect(subir()).resolves.toMatchObject({ success: false });
    expect(db.imagenes).toHaveLength(3);
  });

  it("borrar una foto que ya no existe no es un error", async () => {
    await expect(deleteImagenRespuesta("no-existe")).resolves.toEqual({ success: true });
  });

  it("conserva el archivo mientras otra foto lo comparta", async () => {
    const r2Key = "inspecciones/f1/p1/2.jpg";
    db.imagenes = [
      { id: "a", respuestaId: "r1", r2Key, orden: 2 },
      { id: "b", respuestaId: "r1", r2Key, orden: 2 },
    ];
    await deleteImagenRespuesta("a");
    expect(deleteFileFromR2).not.toHaveBeenCalled();
    await deleteImagenRespuesta("b");
    expect(deleteFileFromR2).toHaveBeenCalledWith(r2Key);
  });
});
