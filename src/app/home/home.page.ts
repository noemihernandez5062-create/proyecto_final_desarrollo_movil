import { ChangeDetectorRef, Component } from '@angular/core';
import { ToastController } from '@ionic/angular/lazy';
import { App } from '@capacitor/app';

import { ResultadoComparacion, ResultadoLiveness, RostrosService } from '../services/rostros.service';
import { Liveness } from '../plugins/liveness';

// Confianza mínima (0-100) de Face Liveness para considerar que la persona es real
// (el mismo valor que el proyecto anterior)
const UMBRAL_LIVENESS = 90;

@Component({
  selector: 'app-home',
  templateUrl: 'home.page.html',
  styleUrls: ['home.page.scss'],
  standalone: false,
})
export class HomePage {

  cargando = false;

  // Paso 1: foto de referencia (la "foto de perfil" contra la que se compara)
  fotoReferencia?: { vistaPrevia: string; base64: string };

  // Paso 2: prueba de vida
  sessionId?: string;
  liveness?: ResultadoLiveness;

  // Paso 3: comparación
  comparacion?: ResultadoComparacion;

  // La app es "zoneless" (sin zone.js): Angular solo redibuja la pantalla cuando se le avisa
  // con markForCheck(). Las respuestas de los plugins nativos y de las Lambdas llegan después
  // de un await, por eso se avisa en cada cambio de estado.
  constructor(
    private rostrosService: RostrosService,
    private toastCtrl: ToastController,
    private cdr: ChangeDetectorRef,
  ) {
    // Si Android cerró la app por falta de memoria mientras la cámara estaba abierta,
    // Capacitor reinicia la app y entrega la foto en este evento (no en takePhoto).
    App.addListener('appRestoredResult', (evento) => {
      const webPath = evento.data?.webPath;
      if (evento.pluginId === 'Camera' && evento.success && webPath) {
        this.rostrosService.procesarFoto(webPath).then((foto) => {
          this.fotoReferencia = foto;
          this.reiniciarVerificacion();
          this.cdr.markForCheck();
        });
      }
    });
  }

  get esPersonaReal(): boolean {
    return this.liveness?.status === 'SUCCEEDED' && Number(this.liveness.confidence) >= UMBRAL_LIVENESS;
  }

  async tomarFotoReferencia() {
    try {
      this.fotoReferencia = await this.rostrosService.tomarFoto();
      this.reiniciarVerificacion();
      this.cdr.markForCheck();
    } catch (e: any) {
      // Si el usuario cierra la cámara sin tomar foto no es un error real
      if (!String(e?.message).toLowerCase().includes('cancel')) {
        await this.avisar('No se pudo usar la cámara: ' + e?.message, 'danger');
      }
    }
  }

  async iniciarPruebaDeVida() {
    if (!this.fotoReferencia) {
      return;
    }
    this.reiniciarVerificacion();
    await this.ejecutar(async () => {
      // Lambda 1 -> detector nativo (plugin) -> Lambda 2 -> Lambda 3
      this.sessionId = await this.rostrosService.crearSesion();
      try {
        await Liveness.iniciar({ sessionId: this.sessionId });
      } catch (e: any) {
        if (e?.code === 'CANCELADO') {
          return;
        }
        throw e;
      }
      this.liveness = await this.rostrosService.obtenerResultados(this.sessionId);
      console.log('Prueba de vida:', this.liveness.status, this.liveness.confidence);
      this.cdr.markForCheck();
      if (this.esPersonaReal) {
        this.comparacion = await this.rostrosService.compararRostros(
          this.liveness.referenceImageBase64,
          this.fotoReferencia!.base64,
        );
        console.log('Comparación:', this.comparacion.match, this.comparacion.similarity);
      }
    });
  }

  private reiniciarVerificacion() {
    this.sessionId = undefined;
    this.liveness = undefined;
    this.comparacion = undefined;
  }

  private async ejecutar(accion: () => Promise<void>) {
    this.cargando = true;
    this.cdr.markForCheck();
    try {
      await accion();
    } catch (e: any) {
      const detalle = typeof e?.error === 'string' ? e.error : e?.message ?? 'Error desconocido';
      await this.avisar('Error: ' + detalle, 'danger');
    } finally {
      this.cargando = false;
      this.cdr.markForCheck();
    }
  }

  private async avisar(message: string, color: 'success' | 'danger') {
    const toast = await this.toastCtrl.create({ message, color, duration: 3000, position: 'top' });
    await toast.present();
  }
}
