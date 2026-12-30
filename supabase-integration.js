/**
 * GRIND GYM — Supabase Integration Layer  v2  (Supabase Auth nativo)
 * ─────────────────────────────────────────────────────────────────
 * Reemplaza las funciones de localStorage de demo.html.
 * Expone todas las operaciones como window._sb.
 *
 * MODELO DE SEGURIDAD:
 *   - La anon key es SEGURA de exponer en el frontend cuando RLS está activado.
 *   - NUNCA usar la service_role key en el frontend.
 *   - Las contraseñas las maneja exclusivamente Supabase Auth (bcrypt + JWT).
 *   - Los datos sensibles se protegen con RLS basado en auth.uid().
 *   - Las operaciones privilegiadas corren en funciones RPC con SECURITY DEFINER.
 *
 * Prerequisito: cargar el CDN de supabase-js v2 ANTES de este script.
 *   <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>
 */

(function () {
  // ══════════════════════════════════════════════════════════════
  //  CONFIGURACIÓN — pegar las keys de tu proyecto Supabase
  //  Settings → API → Project URL y anon public key
  // ══════════════════════════════════════════════════════════════
  const SUPABASE_URL      = 'https://wksfenpjhvxdzncgxyja.supabase.co';
  const SUPABASE_ANON_KEY = 'sb_publishable_u6Crj5-nz-9pt10NMR5LHw_kdFGnyvE';  // anon/public — segura para el frontend con RLS

  // ── Cliente Supabase ──────────────────────────────────────────
  const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      autoRefreshToken: true,     // renueva el JWT antes de que expire
      persistSession:   true,     // guarda la sesión en localStorage del browser
      detectSessionInUrl: true,   // necesario para magic links (futuro)
    },
  });

  // ══════════════════════════════════════════════════════════════
  //  ESTADO INTERNO
  // ══════════════════════════════════════════════════════════════
  let _currentUserId   = null;   // uuid del usuario autenticado
  let _currentUserRole = null;   // 'admin' | 'member'

  // ══════════════════════════════════════════════════════════════
  //  HELPERS INTERNOS
  // ══════════════════════════════════════════════════════════════

  /**
   * Devuelve el rango lunes–viernes de la semana en curso (UTC-3 Montevideo).
   * Si hoy es fin de semana, devuelve la semana siguiente.
   */
  function _currentWeekRange() {
    const now    = new Date();
    const utcMs  = now.getTime() + now.getTimezoneOffset() * 60_000;
    const mvd    = new Date(utcMs - 3 * 3_600_000);   // hora Montevideo (UTC-3)

    const dayIdx = mvd.getDay();                        // 0=Dom … 6=Sáb
    const diffToMonday = dayIdx === 0 ? 1 : dayIdx === 6 ? 2 : -(dayIdx - 1);

    const monday = new Date(mvd);
    monday.setDate(mvd.getDate() + diffToMonday);
    monday.setHours(0, 0, 0, 0);

    const friday = new Date(monday);
    friday.setDate(monday.getDate() + 4);

    const fmt = (d) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    return { monday: fmt(monday), friday: fmt(friday) };
  }

  /**
   * Formatea un timestamp ISO como string legible en hora Montevideo.
   * Ej: '2026-08-04T18:30:00Z' → 'Hoy 15:30' | 'Ayer 22:14' | '04/08 18:30'
   */
  function _formatReservedAt(isoString) {
    if (!isoString) return '';
    const now    = new Date();
    const utcMs  = now.getTime() + now.getTimezoneOffset() * 60_000;
    const mvdNow = new Date(utcMs - 3 * 3_600_000);

    const dt    = new Date(isoString);
    const utcDt = dt.getTime() + dt.getTimezoneOffset() * 60_000;
    const mvdDt = new Date(utcDt - 3 * 3_600_000);

    const todayStr     = mvdNow.toDateString();
    const yesterdayStr = new Date(mvdNow.getTime() - 86_400_000).toDateString();
    const dtStr        = mvdDt.toDateString();

    const hhmm = `${String(mvdDt.getHours()).padStart(2, '0')}:${String(mvdDt.getMinutes()).padStart(2, '0')}`;

    if (dtStr === todayStr)     return `Hoy ${hhmm}`;
    if (dtStr === yesterdayStr) return `Ayer ${hhmm}`;
    return `${String(mvdDt.getDate()).padStart(2, '0')}/${String(mvdDt.getMonth() + 1).padStart(2, '0')} ${hhmm}`;
  }

  /**
   * Mapea una fila de bookings al formato esperado por demo.html.
   */
  function _mapBooking(row) {
    return {
      id:         row.id,
      classId:    row.class_id,
      userId:     row.user_id,       // uuid string o null
      name:       row.member_name,
      plan:       row.member_plan || '',
      classDate:  row.class_date,
      status:     row.status,
      reservedAt: _formatReservedAt(row.reserved_at),
      createdAt:  row.created_at,
    };
  }

  /**
   * Mapea una fila de classes (o class_occupancy) al formato de demo.html.
   * El campo `reservas` puede venir de la vista o calcularse externamente.
   */
  function _mapClass(row, reservasOverride) {
    return {
      id:        row.id,
      actividad: row.actividad,
      dia:       row.dia,
      horario:   row.horario,
      duracion:  row.duracion,
      capacidad: row.capacidad,
      reservas:  reservasOverride !== undefined ? Number(reservasOverride) : Number(row.reservas ?? 0),
      estado:    row.estado,
      desc:      row.descripcion || '',
    };
  }

  /**
   * Mapea una fila de profiles al formato de demo.html.
   * Compatible con el array `users` que usa demo.html.
   * NOTA: sin campo `pass` — las contraseñas no existen en profiles.
   */
  function _mapProfile(row) {
    return {
      id:        row.id,           // uuid string
      name:      row.name,
      ci:        row.ci || '',
      email:     row.email || '',  // get_all_profiles lo obtiene de auth.users para el admin
      role:      row.role,
      plan:      row.plan,
      active:    row.active,
      priority:  row.priority,
      oneOnOne:  row.one_on_one  || false,
      paseLibre: row.pase_libre  || false,
      planStart: row.plan_start || null,
      createdAt: row.created_at || null,
      contractStart: row.contract_start || null,
      paymentMethod: row.payment_method || '',
      contractEnd:   row.contract_end   || null,
      sex:           row.sex            || '',
      birthDate:     row.birth_date     || null,
      contractFinish: row.contract_finish || null,
      mandateActive:  !!row.mandate_active,
      mandateSince:   row.mandate_since   || null,
      inactiveAt:     row.inactive_at     || null,
      payers:         row.payers          || '',
      promo:          row.promo           || '',
      gnetId:         row.gnet_id         || '',
    };
  }

  /**
   * Carga datos adicionales del usuario autenticado (email desde session).
   * Combina el profile de profiles con el email de auth.users (session).
   */
  function _mergeProfileWithSession(profile, session) {
    if (!profile) return null;
    return {
      ..._mapProfile(profile),
      email: session?.user?.email || '',
    };
  }

  // ══════════════════════════════════════════════════════════════
  //  CARGA DE DATOS SEGÚN ROL
  // ══════════════════════════════════════════════════════════════

  /**
   * Carga todos los datos para el usuario autenticado.
   *
   * Admin:  get_all_profiles (RPC) + todas las clases + bookings de la semana
   * Member: su propio profile + todas las clases + solo sus bookings
   *
   * Retorna: { users, classes, bookings }  en formato compatible con demo.html
   */
  async function _loadData(session, profile) {
    const isAdmin = profile?.role === 'admin';
    const { monday, friday } = _currentWeekRange();

    try {
      let usersPromise, classesPromise, bookingsPromise;

      if (isAdmin) {
        // Admin: obtener todos los perfiles vía RPC (seguro, verificado en SQL)
        usersPromise = supabase.rpc('get_all_profiles');
      } else {
        // Member: solo su propio perfil (ya lo tenemos, no necesitamos query extra)
        usersPromise = Promise.resolve({ data: [profile], error: null });
      }

      // Clases: todos los usuarios pueden ver el horario (policy pública)
      classesPromise = supabase
        .from('class_occupancy')
        .select('*')
        .eq('estado', 'active')
        .order('dia')
        .order('horario');

      if (isAdmin) {
        // Admin: todos los bookings de la semana
        bookingsPromise = supabase
          .from('bookings')
          .select('*')
          .gte('class_date', monday)
          .lte('class_date', friday)
          .order('reserved_at', { ascending: false });
      } else {
        // Member: solo sus propios bookings (RLS refuerza esto en el servidor)
        bookingsPromise = supabase
          .from('bookings')
          .select('*')
          .eq('user_id', session.user.id)
          .gte('class_date', monday)
          .lte('class_date', friday)
          .order('reserved_at', { ascending: false });
      }

      const [usersRes, classesRes, bookingsRes] = await Promise.all([
        usersPromise,
        classesPromise,
        bookingsPromise,
      ]);

      if (usersRes.error)    console.error('[_sb] users error:',    usersRes.error);
      if (classesRes.error)  console.error('[_sb] classes error:',  classesRes.error);
      if (bookingsRes.error) console.error('[_sb] bookings error:', bookingsRes.error);

      const bookings = (bookingsRes.data || []).map(_mapBooking);

      // Calcular reservas por classId desde bookings cargados
      // (sobreescribe el valor de class_occupancy para sincronía exacta)
      const reservasPorClass = {};
      for (const b of bookings) {
        if (b.status !== 'absent') {
          reservasPorClass[b.classId] = (reservasPorClass[b.classId] || 0) + 1;
        }
      }

      const classes = (classesRes.data || []).map((row) =>
        _mapClass(row, reservasPorClass[row.id] ?? row.reservas ?? 0)
      );

      // Para admin, get_all_profiles devuelve el perfil junto con el email de auth.users.
      const rawUsers = usersRes.data || [];
      const users = isAdmin
        ? rawUsers.map(_mapProfile)
        : [_mergeProfileWithSession(profile, session)].filter(Boolean);

      return { users, classes, bookings };

    } catch (err) {
      console.error('[_sb] loadData error inesperado:', err);
      return { users: [], classes: [], bookings: [] };
    }
  }

  // ══════════════════════════════════════════════════════════════
  //  API PÚBLICA — window._sb
  // ══════════════════════════════════════════════════════════════
  const _sb = {};

  /**
   * _sb.init()
   * Inicializa la sesión y carga todos los datos al arrancar la app.
   *
   * Sustituye a: loadState() en demo.html
   *
   * Retorna:
   *   Si hay sesión activa:  { session, user, users, classes, bookings }
   *     - user:     perfil del usuario actual (formato demo.html)
   *     - users:    array de perfiles (admin: todos; member: solo el suyo)
   *     - classes:  array con campo `reservas` computado
   *     - bookings: reservas de la semana (admin: todas; member: solo las suyas)
   *   Si no hay sesión:       { session: null }
   *
   * Uso en demo.html:
   *   const result = await _sb.init();
   *   if (result.session) {
   *     currentUser = result.user;
   *     users       = result.users;
   *     classes     = result.classes;
   *     bookings    = result.bookings;
   *   }
   */
  _sb.init = async function () {
    try {
      const { data: { session }, error } = await supabase.auth.getSession();

      if (error) {
        console.error('[_sb.init] getSession error:', error);
        return { session: null };
      }

      if (!session) {
        return { session: null };
      }

      // Cargar el perfil del usuario autenticado
      const { data: profile, error: profileError } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', session.user.id)
        .single();

      if (profileError) {
        console.error('[_sb.init] profile error:', profileError);
        // Si no hay perfil (raro), devolver sesión sin datos
        return { session, user: null };
      }

      // Actualizar estado interno
      _currentUserId   = session.user.id;
      _currentUserRole = profile.role;

      const user = _mergeProfileWithSession(profile, session);
      const { users, classes, bookings } = await _loadData(session, profile);

      return { session, user, users, classes, bookings };

    } catch (err) {
      console.error('[_sb.init] error inesperado:', err);
      return { session: null };
    }
  };

  /**
   * _sb.login(email, password)
   * Autentica al usuario con Supabase Auth (bcrypt automático, JWT).
   *
   * Sustituye a: users.find(u => u.email===email && u.pass===pass) en doLogin()
   *
   * Retorna: objeto user (formato demo) o null si credenciales inválidas / inactivo.
   * Lanza: string de error legible para mostrar en la UI.
   */
  _sb.login = async function (email, password) {
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email:    email.trim().toLowerCase(),
        password: password,
      });

      if (error) {
        // Supabase devuelve 'Invalid login credentials' para email/pass incorrectos
        if (error.message?.toLowerCase().includes('invalid')) {
          throw 'Email o contraseña incorrectos.';
        }
        throw error.message || 'Error al iniciar sesión.';
      }

      if (!data.session || !data.user) {
        throw 'No se pudo iniciar sesión.';
      }

      // Cargar el perfil del usuario
      const { data: profile, error: profileError } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', data.user.id)
        .single();

      if (profileError || !profile) {
        throw 'No se encontró el perfil del usuario. Contactá al administrador.';
      }

      // Verificar que la cuenta esté activa
      if (!profile.active) {
        // Cerrar la sesión recién abierta para no dejar al usuario "logueado pero bloqueado"
        await supabase.auth.signOut();
        throw 'Tu cuenta está desactivada. Contactá al administrador.';
      }

      // Actualizar estado interno
      _currentUserId   = data.user.id;
      _currentUserRole = profile.role;

      return _mergeProfileWithSession(profile, data.session);

    } catch (err) {
      if (typeof err === 'string') throw err;
      console.error('[_sb.login] error inesperado:', err);
      throw 'Error inesperado al iniciar sesión. Intentá de nuevo.';
    }
  };

  /**
   * _sb.logout()
   * Cierra la sesión y limpia el estado interno.
   *
   * Sustituye a: currentUser = null; renderLogin(); en doLogout()
   */
  _sb.logout = async function () {
    try {
      const { error } = await supabase.auth.signOut();
      if (error) console.error('[_sb.logout] error:', error);
    } catch (err) {
      console.error('[_sb.logout] error inesperado:', err);
    } finally {
      _currentUserId   = null;
      _currentUserRole = null;
    }
  };

  /**
   * _sb.createBooking({ classId, classDate, memberName, memberPlan })
   * Crea una reserva verificando cupo y doble reserva atómicamente (RPC).
   *
   * Sustituye a: bookings.push({ ... }); saveState(); en triggerBooking()
   *
   * Retorna: objeto booking (formato demo) o lanza un string de error.
   */
  _sb.createBooking = async function ({ classId, classDate, memberName, memberPlan }) {
    try {
      const { data, error } = await supabase.rpc('create_booking', {
        p_class_id:    classId,
        p_class_date:  classDate,
        p_member_name: memberName,
        p_member_plan: memberPlan || null,
      });

      if (error) {
        // Los mensajes de error vienen de la función RPC y son legibles
        const msg = error.message || error.details || 'Error al crear la reserva.';
        throw msg;
      }

      return data ? _mapBooking(data) : null;

    } catch (err) {
      if (typeof err === 'string') throw err;
      console.error('[_sb.createBooking] error inesperado:', err);
      throw 'Error inesperado al reservar. Intentá de nuevo.';
    }
  };

  /**
   * _sb.cancelBooking(bookingId)
   * Cancela (elimina) la reserva propia del usuario autenticado.
   * RLS en el servidor verifica que user_id = auth.uid() y status = 'reserved'.
   *
   * Sustituye a: bookings = bookings.filter(b => b.id !== id); saveState();
   *
   * Retorna: true si se canceló, false en caso de error.
   */
  _sb.cancelBooking = async function (bookingId) {
    try {
      // El RLS permite DELETE solo si user_id = auth.uid() y status = 'reserved'
      // No hace falta verificar acá: el servidor lo rechaza si no cumple.
      const { error } = await supabase
        .from('bookings')
        .delete()
        .eq('id', bookingId)
        .eq('user_id', _currentUserId);   // defensa extra en el cliente

      if (error) {
        console.error('[_sb.cancelBooking] error:', error);
        return false;
      }
      return true;

    } catch (err) {
      console.error('[_sb.cancelBooking] error inesperado:', err);
      return false;
    }
  };

  /**
   * _sb.setAttendanceStatus(bookingId, status)
   * Marca una reserva como present / absent / reserved.
   * Solo admin (verificado en la función RPC set_attendance_status).
   *
   * Sustituye a: b.status = s; saveState(); en setStatus()
   *
   * Retorna: true si se actualizó, false en caso de error.
   */
  _sb.setAttendanceStatus = async function (bookingId, status) {
    try {
      const { error } = await supabase.rpc('set_attendance_status', {
        booking_id: bookingId,
        new_status:  status,
      });

      if (error) {
        console.error('[_sb.setAttendanceStatus] error:', error);
        return false;
      }
      return true;

    } catch (err) {
      console.error('[_sb.setAttendanceStatus] error inesperado:', err);
      return false;
    }
  };

  /**
   * _sb.adminAddAttendance({ classId, classDate, userId })
   * Registra la asistencia de un socio que vino SIN haber reservado antes
   * (walk-in). Si ya tenía una reserva para esa clase/fecha, la marca
   * presente en vez de duplicarla. Solo admin (RPC admin_add_attendance).
   *
   * Retorna: objeto booking (formato demo) o lanza un string de error.
   */
  _sb.adminAddAttendance = async function ({ classId, classDate, userId }) {
    try {
      const { data, error } = await supabase.rpc('admin_add_attendance', {
        p_class_id:   classId,
        p_class_date: classDate,
        p_user_id:    userId,
      });
      if (error) throw error.message || 'Error al registrar la asistencia.';
      return data ? _mapBooking(data) : null;
    } catch (err) {
      if (typeof err === 'string') throw err;
      console.error('[_sb.adminAddAttendance] error inesperado:', err);
      throw 'Error inesperado al registrar la asistencia.';
    }
  };

  /**
   * _sb.saveClass(classData)
   * Crea o actualiza una clase (upsert).
   * Si classData.id existe → UPDATE; si no → INSERT.
   * Solo admin puede hacerlo (RLS lo verifica en el servidor).
   *
   * Sustituye a: la lógica saveClass() del panel admin
   *
   * Retorna: objeto clase (formato demo) o null en caso de error.
   */
  _sb.saveClass = async function (classData) {
    try {
      const row = {
        actividad:   classData.actividad,
        dia:         classData.dia,
        horario:     classData.horario,
        duracion:    Number(classData.duracion)  || 60,
        capacidad:   Number(classData.capacidad) || 20,
        estado:      classData.estado            || 'active',
        descripcion: classData.desc || classData.descripcion || null,
      };

      let query;
      if (classData.id) {
        query = supabase
          .from('classes')
          .update(row)
          .eq('id', classData.id)
          .select()
          .single();
      } else {
        query = supabase
          .from('classes')
          .insert(row)
          .select()
          .single();
      }

      const { data, error } = await query;
      if (error) {
        console.error('[_sb.saveClass] error:', error);
        return null;
      }
      return data ? _mapClass(data) : null;

    } catch (err) {
      console.error('[_sb.saveClass] error inesperado:', err);
      return null;
    }
  };

  /**
   * _sb.deleteClass(classId)
   * Elimina una clase y sus bookings (CASCADE en la FK).
   * Solo admin (RLS).
   *
   * Retorna: true si se eliminó, false en caso de error.
   */
  _sb.deleteClass = async function (classId) {
    try {
      const { error } = await supabase
        .from('classes')
        .delete()
        .eq('id', classId);

      if (error) {
        console.error('[_sb.deleteClass] error:', error);
        return false;
      }
      return true;

    } catch (err) {
      console.error('[_sb.deleteClass] error inesperado:', err);
      return false;
    }
  };

  /**
   * _sb.adminCreateUser({ email, password, name, ci, plan, priority, oneOnOne, paseLibre })
   * Crea un usuario nuevo (auth.users + profile) vía la Edge Function
   * "clever-service" (Edge Function, nombre real desplegado en Supabase —
   * el código fuente es supabase-function-admin-create-user.ts) — es la
   * única pieza que usa la service_role key,
   * y corre en el servidor, nunca en el navegador.
   *
   * Sustituye a: users.push({...}) en saveUser() del panel admin (caso creación)
   *
   * Retorna: { id } si se creó. Lanza un string de error si falla.
   */
  _sb.adminCreateUser = async function (payload) {
    try {
      const { data, error } = await supabase.functions.invoke('clever-service', {
        body: payload,
      });
      if (error) {
        // El body del error (si vino del propio function) suele tener más detalle
        const detail = data?.error || error.message || 'Error al crear el usuario.';
        throw detail;
      }
      if (data?.error) throw data.error;
      return data;
    } catch (err) {
      if (typeof err === 'string') throw err;
      console.error('[_sb.adminCreateUser] error inesperado:', err);
      throw 'Error inesperado al crear el usuario.';
    }
  };

  /**
   * _sb.adminUpdateEmail({ userId, email })
   * Cambia el email de un socio existente. Corre vía la Edge Function
   * "clever-service" (misma que crea usuarios), con la service_role key
   * del lado del servidor.
   *
   * Retorna: true si se actualizó. Lanza un string de error si falla.
   */
  _sb.adminUpdateEmail = async function ({ userId, email }) {
    try {
      const { data, error } = await supabase.functions.invoke('clever-service', {
        body: { action: 'update_email', userId, email },
      });
      if (error) {
        const detail = data?.error || error.message || 'Error al actualizar el email.';
        throw detail;
      }
      if (data?.error) throw data.error;
      return true;
    } catch (err) {
      if (typeof err === 'string') throw err;
      console.error('[_sb.adminUpdateEmail] error inesperado:', err);
      throw 'Error inesperado al actualizar el email.';
    }
  };

  /**
   * Obtiene nuevamente el email de un usuario para el modal de edición.
   * Evita depender de que el listado guardado en memoria esté actualizado.
   */
  _sb.adminGetUserEmail = async function (userId) {
    const { data, error } = await supabase.rpc('get_all_profiles');
    if (error) {
      console.error('[_sb.adminGetUserEmail] error:', error);
      throw error.message || 'No se pudo obtener el email.';
    }
    return (data || []).find((row) => row.id === userId)?.email || '';
  };

  /**
   * _sb.adminUpdateUser({ userId, name, ci, plan, priority, active, oneOnOne, paseLibre })
   * Actualiza name, ci, plan, priority, active y las etiquetas 1:1 / Pase Libre de un socio.
   * Solo admin (verificado en la función RPC admin_update_user).
   *
   * Sustituye a: saveUser() con esos campos en el panel admin
   *
   * Retorna: true si se actualizó, false en caso de error.
   * Lanza: string de error si el RPC lo rechaza.
   */
  _sb.adminUpdateUser = async function ({ userId, name, ci, plan, priority, active, oneOnOne, paseLibre }) {
    try {
      const { error } = await supabase.rpc('admin_update_user', {
        target_id:      userId,
        new_name:       name,
        new_ci:         ci,
        new_plan:       plan,
        new_priority:   priority,
        new_active:     active,
        new_one_on_one: oneOnOne,
        new_pase_libre: paseLibre,
      });

      if (error) {
        const msg = error.message || 'Error al actualizar el usuario.';
        throw msg;
      }
      return true;

    } catch (err) {
      if (typeof err === 'string') throw err;
      console.error('[_sb.adminUpdateUser] error inesperado:', err);
      throw 'Error inesperado al actualizar el usuario.';
    }
  };

  /**
   * _sb.adminUpdateUserDetails({ userId, contractStart, paymentMethod, contractEnd, sex, birthDate })
   * Guarda fecha de alta del contrato, forma de pago, fecha de baja,
   * sexo y fecha de nacimiento (RPC admin_update_user_details, migración v7).
   * Fechas en formato 'AAAA-MM-DD' o null.
   */
  _sb.adminUpdateUserDetails = async function ({ userId, contractStart, paymentMethod, contractEnd, sex, birthDate, contractFinish, mandateActive, mandateSince }) {
    try {
      const { error } = await supabase.rpc('admin_update_user_details_v2', {
        target_id:           userId,
        new_contract_start:  contractStart  || null,
        new_payment_method:  paymentMethod  || null,
        new_contract_end:    contractEnd    || null,
        new_sex:             sex            || null,
        new_birth_date:      birthDate      || null,
        new_contract_finish: contractFinish || null,
        new_mandate_active:  !!mandateActive,
        new_mandate_since:   mandateSince   || null,
      });
      if (error) throw error.message || 'Error al guardar los datos del contrato.';
      return true;
    } catch (err) {
      if (typeof err === 'string') throw err;
      console.error('[_sb.adminUpdateUserDetails] error inesperado:', err);
      throw 'Error inesperado al guardar los datos del contrato.';
    }
  };

  /* ══ VENTAS DE PRODUCTOS (migración v8) ══════════════════════ */

  function _mapProduct(r) {
    return { id: r.id, name: r.name, price: Number(r.price), active: r.active, sortOrder: r.sort_order };
  }
  function _mapSale(r) {
    return {
      id: r.id, soldAt: r.sold_at, productId: r.product_id, productName: r.product_name,
      unitPrice: Number(r.unit_price), quantity: r.quantity, total: Number(r.total),
      paymentMethod: r.payment_method, note: r.note || '',
    };
  }

  /** Lista de productos. includeHidden=true trae también los ocultos. */
  _sb.loadProducts = async function (includeHidden = false) {
    let q = supabase.from('products').select('*').order('sort_order').order('id');
    if (!includeHidden) q = q.eq('active', true);
    const { data, error } = await q;
    if (error) throw error.message || 'No se pudieron cargar los productos.';
    return (data || []).map(_mapProduct);
  };

  /** Crea (sin id) o actualiza (con id) un producto. */
  _sb.saveProduct = async function ({ id, name, price, active = true, sortOrder = 0 }) {
    const row = { name, price, active, sort_order: sortOrder, updated_at: new Date().toISOString() };
    const q = id
      ? supabase.from('products').update(row).eq('id', id).select().single()
      : supabase.from('products').insert(row).select().single();
    const { data, error } = await q;
    if (error) throw error.message || 'No se pudo guardar el producto.';
    return _mapProduct(data);
  };

  /** Ventas entre dos fechas 'AAAA-MM-DD' (inclusive, hora de Montevideo). */
  _sb.loadSales = async function (fromIso, toIso) {
    const { data, error } = await supabase.from('sales').select('*')
      .gte('sold_at', `${fromIso}T00:00:00-03:00`)
      .lte('sold_at', `${toIso}T23:59:59.999-03:00`)
      .order('sold_at', { ascending: false });
    if (error) throw error.message || 'No se pudieron cargar las ventas.';
    return (data || []).map(_mapSale);
  };

  /** Registra una venta. soldAt opcional (ISO); si no, ahora. */
  _sb.createSale = async function ({ productId, productName, unitPrice, quantity, paymentMethod, note, soldAt }) {
    const row = {
      product_id: productId, product_name: productName, unit_price: unitPrice,
      quantity, payment_method: paymentMethod, note: note || null,
    };
    if (soldAt) row.sold_at = soldAt;
    const { data, error } = await supabase.from('sales').insert(row).select().single();
    if (error) throw error.message || 'No se pudo registrar la venta.';
    return _mapSale(data);
  };

  /** Anula (elimina) una venta cargada por error. */
  /** Corrige medio y nota de una venta (conciliación). */
  _sb.updateSale = async function (id, { paymentMethod, note }) {
    const row = {}; if (paymentMethod) row.payment_method = paymentMethod; if (note !== undefined) row.note = note || null;
    const { error } = await supabase.from('sales').update(row).eq('id', id);
    if (error) throw error.message || 'No se pudo actualizar la venta.';
    return true;
  };

  _sb.deleteSale = async function (id) {
    const { error } = await supabase.from('sales').delete().eq('id', id);
    if (error) throw error.message || 'No se pudo eliminar la venta.';
    return true;
  };

  /** Guarda "Pagan por él" (migración v11). */
  _sb.setPayers = async function (userId, payers) {
    const { error } = await supabase.rpc('admin_set_payers', { target_id: userId, new_payers: payers || '' });
    if (error) throw error.message || 'No se pudo guardar "Pagan por él".';
    return true;
  };

  /* ══ PLANES PROMOCIONALES (migración v12) ═══════════════════ */
  function _mapPromo(r) {
    return { id: r.id, code: r.code, name: r.name, months: r.months, price: Number(r.price),
             saleFrom: r.sale_from || null, saleTo: r.sale_to || null, newOnly: !!r.new_members_only,
             maxInstallments: r.max_installments || 1, debitInstallments: r.debit_installments || 0, zetaArticle: r.zeta_article || '', active: !!r.active, note: r.note || '' };
  }
  /** Promos de cuota. Si la tabla no existe todavía (falta v12) devuelve []. */
  _sb.loadPromos = async function () {
    const { data, error } = await supabase.from('plan_promos').select('*').order('sale_from', { ascending: false }).order('id');
    if (error) { console.warn('[GRIND] plan_promos:', error.message); return []; }
    return (data || []).map(_mapPromo);
  };
  _sb.savePromo = async function (p) {
    const row = { code: p.code, name: p.name, months: p.months, price: p.price, sale_from: p.saleFrom || null, sale_to: p.saleTo || null,
                  new_members_only: !!p.newOnly, max_installments: p.maxInstallments || 1, debit_installments: p.debitInstallments || 0, zeta_article: p.zetaArticle || null,
                  active: p.active !== false, note: p.note || null, updated_at: new Date().toISOString() };
    const q = p.id ? supabase.from('plan_promos').update(row).eq('id', p.id).select().single()
                   : supabase.from('plan_promos').insert(row).select().single();
    const { data, error } = await q;
    if (error) throw error.message || 'No se pudo guardar la promo.';
    return _mapPromo(data);
  };
  _sb.setPromo = async function (userId, promo) {
    const { error } = await supabase.rpc('admin_set_promo', { target_id: userId, new_promo: promo || '' });
    if (error) throw error.message || 'No se pudo guardar la promo del socio.';
    return true;
  };

  /* ══ ID GNET · CONFIGURACIÓN · CONTROL (migración v13) ════════ */
  _sb.setGnetId = async function (userId, gnetId) {
    const { error } = await supabase.rpc('admin_set_gnet_id', { target_id: userId, new_gnet_id: gnetId || '' });
    if (error) throw error.message || 'No se pudo guardar el ID de Gnet.';
    return true;
  };
  /** Configuración compartida: { clave: valor }. Sin la tabla (falta v13) devuelve {}. */
  _sb.loadSettings = async function () {
    const { data, error } = await supabase.from('app_settings').select('*');
    if (error) { console.warn('[GRIND] app_settings:', error.message); return {}; }
    const out = {}; (data || []).forEach(r => { out[r.key] = r.value || {}; out[r.key + '__at'] = r.updated_at; out[r.key + '__by'] = r.updated_by; });
    return out;
  };
  _sb.saveSetting = async function (key, value, by) {
    const { error } = await supabase.from('app_settings').upsert({ key, value, updated_at: new Date().toISOString(), updated_by: by || null }, { onConflict: 'key' });
    if (error) throw error.message || 'No se pudo guardar la configuración.';
    return true;
  };
  function _mapControl(r) {
    return { id: r.id, kind: r.kind, refDate: r.ref_date, amount: r.amount == null ? null : Number(r.amount), description: r.description || '',
             profileId: r.profile_id || null, period: r.period || '', note: r.note || '', status: r.status, resolvedNote: r.resolved_note || '',
             updatedAt: r.updated_at, updatedBy: r.updated_by || '' };
  }
  _sb.loadControlItems = async function () {
    const { data, error } = await supabase.from('control_items').select('*').order('ref_date', { ascending: true }).order('id');
    if (error) { console.warn('[GRIND] control_items:', error.message); return null; }
    return (data || []).map(_mapControl);
  };
  /** Alta o cambio de un agujero. Con id actualiza; sin id inserta. */
  _sb.saveControlItem = async function (it, by) {
    const row = {};
    if (it.kind !== undefined) row.kind = it.kind;
    if (it.refDate !== undefined) row.ref_date = it.refDate || null;
    if (it.amount !== undefined) row.amount = it.amount;
    if (it.description !== undefined) row.description = it.description || null;
    if (it.profileId !== undefined) row.profile_id = it.profileId || null;
    if (it.period !== undefined) row.period = it.period || null;
    if (it.note !== undefined) row.note = it.note || null;
    if (it.status !== undefined) row.status = it.status;
    if (it.resolvedNote !== undefined) row.resolved_note = it.resolvedNote || null;
    row.updated_at = new Date().toISOString(); row.updated_by = by || null;
    const q = it.id ? supabase.from('control_items').update(row).eq('id', it.id).select().single()
                    : supabase.from('control_items').insert(row).select().single();
    const { data, error } = await q;
    if (error) throw error.message || 'No se pudo guardar.';
    return _mapControl(data);
  };
  /** Visitas de Pase Libre importadas del reporte de Urufitness (migración v14). null = falta la tabla. */
  _sb.loadPLVisits = async function (fromIso, toIso) {
    let q = supabase.from('pase_libre_visits').select('*').order('visited_at');
    if (fromIso) q = q.gte('visit_date', fromIso);
    if (toIso) q = q.lte('visit_date', toIso);
    const { data, error } = await q;
    if (error) { console.warn('[GRIND] pase_libre_visits:', error.message); return null; }
    return (data || []).map(r => ({ id: r.id, visitedAt: r.visited_at, date: r.visit_date, ci: r.ci, name: r.name || '', center: r.center || '', origin: r.origin || '', file: r.source_file || '' }));
  };
  /** Guarda visitas; las que ya estaban (misma CI y hora) se ignoran. Devuelve cuántas eran nuevas. */
  _sb.importPLVisits = async function (rows, fileName) {
    const payload = rows.map(r => ({ visited_at: r.visitedAt, visit_date: r.date, ci: r.ci, name: r.name || null, center: r.center || null, origin: r.origin || null, source_file: fileName || null }));
    let added = 0;
    for (let i = 0; i < payload.length; i += 500) {
      const { data, error } = await supabase.from('pase_libre_visits').upsert(payload.slice(i, i + 500), { onConflict: 'ci,visited_at', ignoreDuplicates: true }).select('id');
      if (error) throw error.message || 'No se pudieron guardar las visitas.';
      added += (data || []).length;
    }
    return added;
  };

  /** Reservas entre dos fechas (para el reporte de Pase Libre). */
  _sb.loadBookingsRange = async function (fromIso, toIso) {
    const { data, error } = await supabase.from('bookings').select('*').gte('class_date', fromIso).lte('class_date', toIso);
    if (error) throw error.message || 'No se pudieron leer las reservas.';
    return (data || []).map(_mapBooking);
  };

  /* ══ PAGOS DE CUOTA Y DÉBITO AUTOMÁTICO (migración v10) ═══════ */

  function _mapPayment(r) {
    return { id: r.id, profileId: r.profile_id, period: r.period, amount: Number(r.amount),
             method: r.method, paidAt: r.paid_at, note: r.note || '', batchId: r.batch_id || null };
  }
  /** Todos los pagos de cuota registrados. */
  _sb.loadPayments = async function () {
    const { data, error } = await supabase.from('payments').select('*').order('paid_at', { ascending: false });
    if (error) throw error.message || 'No se pudieron cargar los pagos.';
    return (data || []).map(_mapPayment);
  };
  /** Registra uno o varios pagos: [{ profileId, period, amount, method, paidAt, note, batchId }] */
  _sb.addPayments = async function (list) {
    const rows = list.map(p => ({ profile_id: p.profileId, period: p.period, amount: p.amount, method: p.method,
                                  paid_at: p.paidAt, note: p.note || null, batch_id: p.batchId || null }));
    const { data, error } = await supabase.from('payments').insert(rows).select();
    if (error) throw error.message || 'No se pudo registrar el pago.';
    return (data || []).map(_mapPayment);
  };
  _sb.deletePayment = async function (id) {
    const { error } = await supabase.from('payments').delete().eq('id', id);
    if (error) throw error.message || 'No se pudo eliminar el pago.';
    return true;
  };

  /** Lotes de débito con sus líneas. */
  _sb.loadDebitBatches = async function () {
    const [b, i] = await Promise.all([
      supabase.from('debit_batches').select('*').order('created_at', { ascending: false }),
      supabase.from('debit_batch_items').select('*').order('id'),
    ]);
    if (b.error) throw b.error.message || 'No se pudieron cargar los lotes.';
    if (i.error) throw i.error.message || 'No se pudieron cargar las líneas del lote.';
    const batches = (b.data || []).map(r => ({ id: r.id, chargeDate: r.charge_date, fileName: r.file_name,
      total: Number(r.total), lines: r.lines, status: r.status, createdAt: r.created_at, items: [] }));
    const by = {}; batches.forEach(x => by[x.id] = x);
    (i.data || []).forEach(r => { const bt = by[r.batch_id]; if (bt) bt.items.push({ id: r.id, profileId: r.profile_id,
      ci: r.ci, name: r.name || '', periods: r.periods || [], amount: Number(r.amount), result: r.result }); });
    return batches;
  };
  /** Guarda un lote generado: { chargeDate, fileName, total, items:[{profileId, ci, name, periods, amount}] } */
  _sb.createDebitBatch = async function (bt) {
    const { data, error } = await supabase.from('debit_batches')
      .insert({ charge_date: bt.chargeDate, file_name: bt.fileName, total: bt.total, lines: bt.items.length }).select().single();
    if (error) throw error.message || 'No se pudo guardar el lote.';
    const rows = bt.items.map(x => ({ batch_id: data.id, profile_id: x.profileId, ci: x.ci, name: x.name, periods: x.periods, amount: x.amount }));
    const r2 = await supabase.from('debit_batch_items').insert(rows);
    if (r2.error) throw r2.error.message || 'No se pudieron guardar las líneas del lote.';
    return data.id;
  };
  _sb.setDebitItemResult = async function (itemId, result) {
    const { error } = await supabase.from('debit_batch_items').update({ result }).eq('id', itemId);
    if (error) throw error.message || 'No se pudo guardar el resultado.';
    return true;
  };
  _sb.setDebitBatchStatus = async function (batchId, status) {
    const { error } = await supabase.from('debit_batches').update({ status }).eq('id', batchId);
    if (error) throw error.message || 'No se pudo actualizar el lote.';
    return true;
  };
  _sb.deleteDebitBatch = async function (batchId) {
    const { error } = await supabase.from('debit_batches').delete().eq('id', batchId);
    if (error) throw error.message || 'No se pudo eliminar el lote.';
    return true;
  };

  /* ══ CUPONERAS 1:1 (migración v9) ═══════════════════════════ */

  function _mapCouponType(r) {
    return {
      id: r.id, name: r.name, classes: r.classes, price: Number(r.price),
      validityMonths: r.validity_months, maxPerWeek: r.max_per_week, profileId: r.profile_id || null,
      active: r.active, sortOrder: r.sort_order,
    };
  }
  function _mapCouponBook(r) {
    return {
      id: r.id, profileId: r.profile_id, typeId: r.type_id, typeName: r.type_name,
      classesTotal: r.classes_total, price: Number(r.price), paymentMethod: r.payment_method,
      purchasedAt: r.purchased_at, expiresAt: r.expires_at, note: r.note || '', uses: [],
    };
  }
  function _mapCouponUse(r) {
    return { id: r.id, bookId: r.book_id, usedAt: r.used_at, kind: r.kind, note: r.note || '' };
  }

  /** Tipos de cuponera. includeHidden=true trae también los ocultos. */
  _sb.loadCouponTypes = async function (includeHidden = false) {
    let q = supabase.from('coupon_types').select('*').order('sort_order').order('id');
    if (!includeHidden) q = q.eq('active', true);
    const { data, error } = await q;
    if (error) throw error.message || 'No se pudieron cargar los tipos de cuponera.';
    return (data || []).map(_mapCouponType);
  };

  /** Crea (sin id) o actualiza (con id) un tipo de cuponera. */
  _sb.saveCouponType = async function (t) {
    const row = {
      name: t.name, classes: t.classes, price: t.price, validity_months: t.validityMonths,
      max_per_week: t.maxPerWeek || null, profile_id: t.profileId || null,
      active: t.active !== false, sort_order: t.sortOrder || 0, updated_at: new Date().toISOString(),
    };
    const q = t.id
      ? supabase.from('coupon_types').update(row).eq('id', t.id).select().single()
      : supabase.from('coupon_types').insert(row).select().single();
    const { data, error } = await q;
    if (error) throw error.message || 'No se pudo guardar el tipo de cuponera.';
    return _mapCouponType(data);
  };

  /** Todas las cuponeras compradas, cada una con su lista de usos. */
  _sb.loadCouponBooks = async function () {
    const [b, u] = await Promise.all([
      supabase.from('coupon_books').select('*').order('purchased_at', { ascending: false }),
      supabase.from('coupon_uses').select('*').order('used_at', { ascending: false }),
    ]);
    if (b.error) throw b.error.message || 'No se pudieron cargar las cuponeras.';
    if (u.error) throw u.error.message || 'No se pudieron cargar los usos.';
    const books = (b.data || []).map(_mapCouponBook);
    const byId = {}; books.forEach(x => byId[x.id] = x);
    (u.data || []).forEach(r => { const bk = byId[r.book_id]; if (bk) bk.uses.push(_mapCouponUse(r)); });
    return books;
  };

  /** Registra la compra de una cuponera. Fechas 'AAAA-MM-DD'. */
  _sb.createCouponBook = async function (bk) {
    const row = {
      profile_id: bk.profileId, type_id: bk.typeId || null, type_name: bk.typeName,
      classes_total: bk.classesTotal, price: bk.price, payment_method: bk.paymentMethod,
      purchased_at: bk.purchasedAt, expires_at: bk.expiresAt, note: bk.note || null,
    };
    const { data, error } = await supabase.from('coupon_books').insert(row).select().single();
    if (error) throw error.message || 'No se pudo registrar la cuponera.';
    return _mapCouponBook(data);
  };

  /** Anula una compra (borra la cuponera y sus usos). */
  _sb.deleteCouponBook = async function (id) {
    const { error } = await supabase.from('coupon_books').delete().eq('id', id);
    if (error) throw error.message || 'No se pudo anular la cuponera.';
    return true;
  };

  /** Descuenta una clase de una cuponera. */
  _sb.addCouponUse = async function ({ bookId, usedAt, kind, note }) {
    const { data, error } = await supabase.from('coupon_uses')
      .insert({ book_id: bookId, used_at: usedAt, kind: kind || 'Clase', note: note || null })
      .select().single();
    if (error) throw error.message || 'No se pudo registrar la clase.';
    return _mapCouponUse(data);
  };

  /** Deshace una clase descontada por error. */
  _sb.deleteCouponUse = async function (id) {
    const { error } = await supabase.from('coupon_uses').delete().eq('id', id);
    if (error) throw error.message || 'No se pudo deshacer la clase.';
    return true;
  };

  /**
   * _sb.adminDeleteUser(userId)
   * Elimina un usuario de auth.users (cascade → profiles, bookings→null).
   * Solo admin (verificado en la función RPC admin_delete_user).
   *
   * Retorna: true si se eliminó, false en caso de error.
   * Lanza: string de error si el RPC lo rechaza.
   */
  _sb.adminDeleteUser = async function (userId) {
    try {
      const { error } = await supabase.rpc('admin_delete_user', {
        target_id: userId,
      });

      if (error) {
        const msg = error.message || 'Error al eliminar el usuario.';
        throw msg;
      }
      return true;

    } catch (err) {
      if (typeof err === 'string') throw err;
      console.error('[_sb.adminDeleteUser] error inesperado:', err);
      throw 'Error inesperado al eliminar el usuario.';
    }
  };

  /**
   * _sb.loadLeaderboard()
   * Ranking público por disciplina (top asistencias), vía RPC get_discipline_leaderboard.
   * No requiere sesión — usable en la sección MVPs del sitio público.
   *
   * Retorna: array de { actividad, display, count }.
   */
  _sb.loadLeaderboard = async function () {
    try {
      const { data, error } = await supabase.rpc('get_discipline_leaderboard');
      if (error) {
        console.error('[_sb.loadLeaderboard] error:', error);
        return [];
      }
      return (data || []).map((row) => ({
        actividad: row.actividad,
        display:   row.display_name,
        count:     Number(row.cnt),
      }));
    } catch (err) {
      console.error('[_sb.loadLeaderboard] error inesperado:', err);
      return [];
    }
  };

  /**
   * _sb.loadBookingsForDate(dateIso)
   * Carga las reservas de UNA fecha específica, sin límite hacia atrás
   * (para poder pasar lista de cualquier clase pasada, no solo esta semana).
   * Admin ve todas (RLS bookings_select_admin); un member vería solo las suyas.
   *
   * Retorna: array de bookings (formato demo).
   */
  _sb.loadBookingsForDate = async function (dateIso) {
    try {
      const { data, error } = await supabase
        .from('bookings')
        .select('*')
        .eq('class_date', dateIso)
        .order('reserved_at', { ascending: false });

      if (error) {
        console.error('[_sb.loadBookingsForDate] error:', error);
        return [];
      }
      return (data || []).map(_mapBooking);
    } catch (err) {
      console.error('[_sb.loadBookingsForDate] error inesperado:', err);
      return [];
    }
  };

  /**
   * _sb.loadBookingsForWeek(mondayIso, fridayIso)
   * Carga las reservas de una semana arbitraria (para el Dashboard general,
   * navegable libremente hacia atrás, no solo la semana actual).
   * Admin ve todas (RLS bookings_select_admin).
   *
   * Retorna: array de bookings (formato demo).
   */
  _sb.loadBookingsForWeek = async function (mondayIso, fridayIso) {
    try {
      const { data, error } = await supabase
        .from('bookings')
        .select('*')
        .gte('class_date', mondayIso)
        .lte('class_date', fridayIso)
        .order('reserved_at', { ascending: false });

      if (error) {
        console.error('[_sb.loadBookingsForWeek] error:', error);
        return [];
      }
      return (data || []).map(_mapBooking);
    } catch (err) {
      console.error('[_sb.loadBookingsForWeek] error inesperado:', err);
      return [];
    }
  };

  /**
   * _sb.loadPublicClasses()
   * Carga el horario público (sin necesidad de sesión). Usar para visitantes
   * anónimos que todavía no iniciaron sesión.
   *
   * Retorna: array de clases (formato demo, con `reservas` desde class_occupancy).
   */
  _sb.loadPublicClasses = async function () {
    try {
      const { data, error } = await supabase
        .from('class_occupancy')
        .select('*')
        .eq('estado', 'active')
        .order('dia')
        .order('horario');

      if (error) {
        console.error('[_sb.loadPublicClasses] error:', error);
        return [];
      }
      return (data || []).map((row) => _mapClass(row));

    } catch (err) {
      console.error('[_sb.loadPublicClasses] error inesperado:', err);
      return [];
    }
  };

  /**
   * _sb.loadData()
   * Recarga todos los datos del usuario actual (útil tras mutaciones).
   *
   * Retorna: { users, classes, bookings } o null si no hay sesión.
   */
  _sb.loadData = async function () {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return null;

      const { data: profile } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', session.user.id)
        .single();

      if (!profile) return null;
      return await _loadData(session, profile);

    } catch (err) {
      console.error('[_sb.loadData] error inesperado:', err);
      return null;
    }
  };

  /**
   * _sb.onAuthStateChange(callback)
   * Suscribe al cambio de estado de autenticación (login / logout / token refresh).
   * Útil para reaccionar automáticamente cuando el JWT expira y se renueva.
   *
   * callback(event, session) donde event puede ser:
   *   'SIGNED_IN' | 'SIGNED_OUT' | 'TOKEN_REFRESHED' | 'USER_UPDATED'
   *
   * Retorna: objeto subscription con método .unsubscribe()
   *
   * Uso:
   *   const { data: sub } = _sb.onAuthStateChange(async (event, session) => {
   *     if (event === 'SIGNED_OUT') { renderLogin(); }
   *   });
   *   // Para desuscribir: sub.subscription.unsubscribe();
   */
  _sb.onAuthStateChange = function (callback) {
    return supabase.auth.onAuthStateChange(callback);
  };

  // ── Exponer en window ────────────────────────────────────────
  window._sb = _sb;

})();


/* ══════════════════════════════════════════════════════════════
   SETUP — instrucciones paso a paso para activar Supabase
   ══════════════════════════════════════════════════════════════

   PASO 1 — Crear el proyecto en Supabase
   ───────────────────────────────────────
   - Ir a https://supabase.com → "New project"
   - Nombre: grind-mvd  |  Región: South America (São Paulo)
   - Guardar la contraseña de la DB en un lugar seguro.

   PASO 2 — Ejecutar el schema SQL
   ────────────────────────────────
   - En el Dashboard del proyecto → SQL Editor
   - Pegar y ejecutar supabase-schema.sql completo.
   - Verificar en Table Editor que existen: profiles, classes, bookings
     y la vista class_occupancy.

   PASO 3 — Crear los usuarios en Supabase Auth
   ─────────────────────────────────────────────
   - Authentication → Users → "Add user" → "Create new user"
   - Crear los usuarios reales con sus emails y contraseñas seguras:

       Nacho (admin):   nacho@grind.uy  /  contraseña segura
       Laza  (admin):   laza@grind.uy   /  contraseña segura
       Socio demo:      socio@grind.uy  /  contraseña segura

   - Al crear cada usuario el trigger crea automáticamente su fila en profiles.

   PASO 4 — Promover a Nacho y Laza como admins
   ──────────────────────────────────────────────
   - Table Editor → profiles
   - Buscar la fila de nacho@grind.uy → editar: role = 'admin', plan = '—'
   - Repetir para laza@grind.uy
   - Los admins pueden gestionar el resto desde el panel de la app.

   PASO 5 — Copiar las keys del proyecto
   ──────────────────────────────────────
   - Settings → API
   - Copiar "Project URL"  → reemplazar SUPABASE_URL arriba
   - Copiar "anon public"  → reemplazar SUPABASE_ANON_KEY arriba
   - NUNCA copiar la "service_role" key en este archivo.

   PASO 6 — Integrar en demo.html
   ────────────────────────────────
   - Agregar antes del </body>:
       <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>
       <script src="supabase-integration.js"></script>

   - Actualizar el Content-Security-Policy en demo.html.
     En el meta CSP, agregar a connect-src:
       https://YOUR_PROJECT.supabase.co

   PASO 7 — Reemplazar loadState() y doLogin() en demo.html
   ──────────────────────────────────────────────────────────
   Arranque (reemplazar loadState()):
     const result = await _sb.init();
     if (result.session) {
       currentUser = result.user;
       users       = result.users;
       classes     = result.classes;
       bookings    = result.bookings;
       renderApp();
     } else {
       renderLogin();
     }

   Login (reemplazar users.find()):
     try {
       const user = await _sb.login(emailInput, passInput);
       currentUser = user;
       // recargar datos con el rol del usuario
       const data  = await _sb.loadData();
       users       = data.users;
       classes     = data.classes;
       bookings    = data.bookings;
       renderApp();
     } catch (errMsg) {
       showLoginError(errMsg);
     }

   Logout (reemplazar lógica de logout):
     await _sb.logout();
     renderLogin();

   PASO 8 — Reemplazar saveState() con las funciones _sb.*
   ─────────────────────────────────────────────────────────
     triggerBooking()       → await _sb.createBooking({ classId, classDate, memberName, memberPlan })
     cancelBooking()        → await _sb.cancelBooking(bookingId)
     setStatus()            → await _sb.setAttendanceStatus(bookingId, status)
     saveClass()  (admin)   → await _sb.saveClass(classData)
     deleteClass() (admin)  → await _sb.deleteClass(classId)
     adminUpdate() (admin)  → await _sb.adminUpdateUser({ userId, plan, priority, active })
     deleteUser()  (admin)  → await _sb.adminDeleteUser(userId)

   NOTAS DE SEGURIDAD:
   ─────────────────────
   - La anon key es pública: el frontend la puede exponer. La seguridad
     la provee RLS (Row Level Security) en el servidor de Supabase.
   - Las contraseñas son manejadas 100% por Supabase Auth (bcrypt).
     Nunca llegan a tus tablas personalizadas.
   - Los emails de los usuarios están en auth.users (gestionados por Supabase).
     La tabla profiles no tiene email para evitar duplicación; el email viene
     del objeto session.user.email al hacer login.
   - Las funciones RPC con SECURITY DEFINER verifican is_admin() antes de
     ejecutar cualquier operación privilegiada. Un member no puede invocarlas
     exitosamente aunque llame al RPC directamente.

══════════════════════════════════════════════════════════════ */
