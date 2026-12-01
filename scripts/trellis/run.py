# 로컬 TRELLIS.2 Gradio(127.0.0.1:8080)에 배경을 지운 그림을 넣어 GLB를 받습니다. TRELLIS 설치본의 python으로 실행합니다.
# 사용: python -I run.py <그림.png> <나올.glb> [면 수 50000] [해상도 512]
import shutil, sys, time
from gradio_client import Client, handle_file
img, out, faces = sys.argv[1], sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 50000
res = sys.argv[4] if len(sys.argv) > 4 else "512"
t0 = time.time()
c = Client("http://127.0.0.1:8080/", verbose=False)
c.predict(api_name="/start_session")
c.predict(image=handle_file(img), seed=0, resolution=res, api_name="/image_to_3d")
t1 = time.time()
glb, dl = c.predict(decimation_target=faces, texture_size=1024, api_name="/extract_glb")
t2 = time.time()
src = dl if isinstance(dl, str) else glb
shutil.copy(src, out)
print(f"generate {t1-t0:.1f}s extract {t2-t1:.1f}s -> {out}")
