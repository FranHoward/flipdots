export type RGB = readonly [red: number, green: number, blue: number];
type RgbaImage = Pick<ImageData, 'width' | 'height' | 'data'>;

export interface SampledCell {
    coverage: number;
    rgb: RGB | null;
}

export async function decodePng(file: Blob): Promise<ImageData> {
    const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
    const header = new Uint8Array(await file.slice(0, pngSignature.length).arrayBuffer());
    if (!pngSignature.every((byte, index) => header[index] === byte)) {
        throw new Error('Invalid PNG signature.');
    }

    const bitmap = await createImageBitmap(file);
    try {
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('Could not create a 2D canvas.');
        ctx.drawImage(bitmap, 0, 0);
        return ctx.getImageData(0, 0, canvas.width, canvas.height);
    } finally {
        bitmap.close();
    }
}

/** Samples a centered, aspect-fit RGBA image into rows of coverage and color. */
export function sampleRgbaGrid(
    image: RgbaImage,
    cols: number,
    rows: number,
): SampledCell[][] {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) {
        throw new RangeError('Grid dimensions must be positive integers.');
    }

    const { width, height, data } = image;
    const fitWidth = cols * height <= rows * width;
    // Use a common integer scale so centering and fractional pixel overlaps stay exact.
    const cellSize = 2 * (fitWidth ? width : height);
    const pixelSize = 2 * (fitWidth ? cols : rows);
    const offsetX = (cols * cellSize - width * pixelSize) / 2;
    const offsetY = (rows * cellSize - height * pixelSize) / 2;
    const opaqueCellAlpha = 255 * cellSize * cellSize;

    return Array.from({ length: rows }, (_, row) => {
        const top = row * cellSize - offsetY;
        const bottom = top + cellSize;
        const firstY = Math.max(0, Math.floor(top / pixelSize));
        const endY = Math.min(height, Math.ceil(bottom / pixelSize));

        return Array.from({ length: cols }, (_, col) => {
            const left = col * cellSize - offsetX;
            const right = left + cellSize;
            const firstX = Math.max(0, Math.floor(left / pixelSize));
            const endX = Math.min(width, Math.ceil(right / pixelSize));
            if (firstX >= endX || firstY >= endY) return { coverage: 0, rgb: null };

            let alphaSum = 0;
            let redSum = 0;
            let greenSum = 0;
            let blueSum = 0;
            for (let y = firstY; y < endY; y++) {
                const overlapY = Math.min(bottom, (y + 1) * pixelSize) - Math.max(top, y * pixelSize);
                for (let x = firstX; x < endX; x++) {
                    const overlapX = Math.min(right, (x + 1) * pixelSize) - Math.max(left, x * pixelSize);
                    const index = (y * width + x) * 4;
                    const weight = data[index + 3] * overlapX * overlapY;
                    alphaSum += weight;
                    redSum += data[index] * weight;
                    greenSum += data[index + 1] * weight;
                    blueSum += data[index + 2] * weight;
                }
            }

            return {
                // Include the full cell area so space outside the image contributes zero coverage.
                coverage: alphaSum / opaqueCellAlpha,
                // Weight colors by visible area so transparent pixels never tint the result.
                rgb: alphaSum === 0 ? null : [
                    Math.round(redSum / alphaSum),
                    Math.round(greenSum / alphaSum),
                    Math.round(blueSum / alphaSum),
                ],
            };
        });
    });
}

/** Returns row-major alpha coverage in [0, 1]. */
export function sampleAlphaCoverage(image: RgbaImage, cols: number, rows: number): number[][] {
    return sampleRgbaGrid(image, cols, rows).map(row => row.map(cell => cell.coverage));
}
