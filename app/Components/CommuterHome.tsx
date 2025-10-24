//CommuterHome

import * as Location from 'expo-location';
import { collection, getDocs, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { getDistance } from 'geolib';
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Easing,
  Image,
  Modal,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import MapView, { Marker, Polyline } from 'react-native-maps';
import { SafeAreaView } from 'react-native-safe-area-context';
import { db } from '../../firebase/firebaseConfig';

// Add your Google Maps API key here
const GOOGLE_MAPS_API_KEY = 'AIzaSyC6g_Ol7V-4katHGzm7TTgYXbOZqCcGgdE';

// Test location in Manila
const TEST_LOCATION = {
  latitude: 14.5518,
  longitude: 121.0484
};

interface Route {
  id: string;
  name: string;
  color: string;
}

interface Station {
  id: string;
  name: string;
  coordinates: {
    latitude: number;
    longitude: number;
  };
  order: number;
  routeId: string;
}

interface Bus {
  id: string;
  currentLocation: {
    latitude: number;
    longitude: number;
  };
  nextStationId: string;
  routeId: string;
  isActive: boolean;
}

interface Coordinate {
  latitude: number;
  longitude: number;
}

interface RouteResult {
  coordinates: Coordinate[];
  distanceText?: string;
  durationText?: string;
  distanceValue?: number; // meters
  durationValue?: number; // seconds
}

export default function CommuterHome() {
  const mapRef = useRef<MapView>(null);
  const watcherRef = useRef<Location.LocationSubscription | null>(null);

  const [selectedRoute, setSelectedRoute] = useState<Route | null>(null);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [stations, setStations] = useState<Station[]>([]);
  const [activeBuses, setActiveBuses] = useState<Bus[]>([]);
  const [userLocation, setUserLocation] = useState<{ latitude: number; longitude: number } | null>(null);
  const [dropdownVisible, setDropdownVisible] = useState(false);
  const [loading, setLoading] = useState(false);
  const [userToStationRoute, setUserToStationRoute] = useState<Coordinate[] | null>(null);
  const [routeCache, setRouteCache] = useState<Map<string, Coordinate[]>>(new Map());
  const [apiCallCount, setApiCallCount] = useState(0);
  const [stationsRoutePolyline, setStationsRoutePolyline] = useState<Coordinate[]>([]);
  const [loadingRoute, setLoadingRoute] = useState(false);
  const [usingTestLocation, setUsingTestLocation] = useState(false);
  const [showStationModal, setShowStationModal] = useState(false);

  // nearestStationInfo now holds both API texts and live numeric values
  const [nearestStationInfo, setNearestStationInfo] = useState<{
    name: string;
    distance: number; // straight-line meters (live)
    distanceText?: string; // from directions API (initial)
    durationText?: string; // from directions API (initial)
    distanceValue?: number; // from directions API (meters)
    durationValue?: number; // from directions API (seconds)
  } | null>(null);

  // Keep the exact nearest station coordinates to compute live updates
  const [nearestStationCoords, setNearestStationCoords] = useState<Coordinate | null>(null);

  const overlayOpacity = useRef(new Animated.Value(0)).current;
  const MAX_API_CALLS_PER_SESSION = 50;

  useEffect(() => {
    loadRoutes();
    requestLocationPermission(); // gets initial location & starts watcher
    return () => {
      // cleanup watcher on unmount
      if (watcherRef.current) {
        watcherRef.current.remove();
        watcherRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (selectedRoute) {
      loadStations(selectedRoute.id);
      const unsubscribe = loadActiveBuses(selectedRoute.id);
      return () => {
        if (unsubscribe) unsubscribe();
      };
    }
  }, [selectedRoute]);

  useEffect(() => {
    if (stations.length > 1) {
      fetchCompleteRoute();
    } else {
      setStationsRoutePolyline([]);
    }
  }, [stations]);

  // --- LOCATION WATCHER START/STOP ---
  const startLocationWatcher = async () => {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        console.warn('Location permission not granted for watcher');
        return;
      }

      // Avoid creating multiple watchers
      if (watcherRef.current) return;

      watcherRef.current = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.High,
          distanceInterval: 10, // update every 10 meters
          timeInterval: 2000,   // or every 2s
        },
        (loc) => {
          const newLoc = { latitude: loc.coords.latitude, longitude: loc.coords.longitude };
          setUserLocation(newLoc);

          // If we have a target station, update live distance/duration estimate
          if (nearestStationCoords) {
            const straightMeters = getDistance(newLoc, nearestStationCoords);
            // estimate walking speed: 80 meters per minute (~4.8 km/h)
            const estMinutes = straightMeters / 80;
            // update only numeric fields and computed texts (do not re-call Directions API to avoid quota)
            setNearestStationInfo(prev => {
              if (!prev) return prev;
              return {
                ...prev,
                distance: straightMeters,
                distanceText: `${(straightMeters / 1000).toFixed(2)} km`,
                durationText: `${Math.max(1, Math.round(estMinutes))} min`
              };
            });
            fadeOverlayIn();
          }
        }
      );
    } catch (error) {
      console.error('startLocationWatcher error:', error);
    }
  };

  const stopLocationWatcher = () => {
    if (watcherRef.current) {
      watcherRef.current.remove();
      watcherRef.current = null;
    }
  };

  const fadeOverlayIn = () => {
    Animated.timing(overlayOpacity, {
      toValue: 1,
      duration: 300,
      easing: Easing.out(Easing.ease),
      useNativeDriver: true,
    }).start();
  };

  // --- END WATCHER ---

  const requestLocationPermission = async () => {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status === 'granted') {
        const location = await Location.getCurrentPositionAsync({});
        const userCoords = {
          latitude: location.coords.latitude,
          longitude: location.coords.longitude
        };

        // Check if user is far from Manila (more than 100km)
        const distanceFromManila = getDistance(userCoords, TEST_LOCATION);

        if (distanceFromManila > 100000) {
          Alert.alert(
            'Location Warning',
            'You seem to be far from Manila. Would you like to use a test location in Manila instead?',
            [
              {
                text: 'Use Test Location',
                onPress: () => {
                  setUserLocation(TEST_LOCATION);
                  setUsingTestLocation(true);
                  console.log('Using test location:', TEST_LOCATION);
                  // stop real watcher if running
                  stopLocationWatcher();
                }
              },
              {
                text: 'Use My Location',
                onPress: async () => {
                  setUserLocation(userCoords);
                  setUsingTestLocation(false);
                  console.log('User location:', userCoords);
                  // start live watcher
                  await startLocationWatcher();
                }
              }
            ]
          );
        } else {
          setUserLocation(userCoords);
          setUsingTestLocation(false);
          // start live watcher
          await startLocationWatcher();
          console.log('User location:', userCoords);
        }
      } else {
        Alert.alert('Permission Denied', 'Location permission is required');
      }
    } catch (error) {
      console.error('Location error:', error);
    }
  };

  const toggleTestLocation = () => {
    if (usingTestLocation) {
      // Switch back to real location
      requestLocationPermission();
      setUsingTestLocation(false);
    } else {
      // Use test location
      stopLocationWatcher();
      setUserLocation(TEST_LOCATION);
      setUsingTestLocation(true);

      // Center map on test location
      mapRef.current?.animateToRegion({
        latitude: TEST_LOCATION.latitude,
        longitude: TEST_LOCATION.longitude,
        latitudeDelta: 0.05,
        longitudeDelta: 0.05,
      }, 1000);

      Alert.alert('Test Location', 'Now using test location in Manila');
    }
  };

  const loadRoutes = async () => {
    try {
      const routesCollection = collection(db, 'route');
      const routesSnapshot = await getDocs(routesCollection);
      const routesData: Route[] = routesSnapshot.docs.map(doc => ({
        id: doc.id,
        name: doc.data().name || doc.id,
        color: doc.data().color || '#1E1E1E'
      }));
      console.log('Routes loaded:', routesData);
      setRoutes(routesData);
      if (routesData.length > 0) {
        setSelectedRoute(routesData[0]);
      }
    } catch (error) {
      console.error('Error loading routes:', error);
      Alert.alert('Error', 'Failed to load routes');
    }
  };

  const loadStations = async (routeId: string) => {
    try {
      const stationsQuery = query(
        collection(db, 'stations'),
        where('routeId', '==', routeId),
        orderBy('order', 'asc')
      );
      const stationsSnapshot = await getDocs(stationsQuery);
      const stationsData: Station[] = stationsSnapshot.docs.map(doc => {
        const data = doc.data();
        const coords = data.Coordinates || data.coordinates || {};
        return {
          id: doc.id,
          name: data.name,
          coordinates: {
            latitude: coords.latitude || coords['latitude '],
            longitude: coords.longitude || coords['longitude '] || coords['longittude']
          },
          order: data.order,
          routeId: data.routeId
        };
      }).filter(station =>
        station.coordinates.latitude && station.coordinates.longitude
      ) as Station[];
      console.log('Stations loaded:', stationsData);
      setStations(stationsData);
    } catch (error) {
      console.error('Error loading stations:', error);
    }
  };

  const loadActiveBuses = (routeId: string) => {
    try {
      const busesQuery = query(
        collection(db, 'activeBuses'),
        where('routeId', '==', routeId),
        where('isActive', '==', true)
      );

      const unsubscribe = onSnapshot(busesQuery, snapshot => {
        const busesData: Bus[] = snapshot.docs.map(doc => {
          const data = doc.data();
          return {
            id: doc.id,
            currentLocation: data.currentLocation || data.CurrentLocation,
            nextStationId: data.nextStationId,
            routeId: data.routeId,
            isActive: data.isActive
          };
        }) as Bus[];
        console.log('Active buses loaded:', busesData);
        setActiveBuses(busesData);
      });

      return unsubscribe;
    } catch (error) {
      console.error('Error loading buses:', error);
    }
  };

  const decodePolyline = (encoded: string): Coordinate[] => {
    const poly: Coordinate[] = [];
    let index = 0;
    const len = encoded.length;
    let lat = 0;
    let lng = 0;

    while (index < len) {
      let b;
      let shift = 0;
      let result = 0;
      do {
        b = encoded.charCodeAt(index++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      const dlat = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
      lat += dlat;

      shift = 0;
      result = 0;
      do {
        b = encoded.charCodeAt(index++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      const dlng = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
      lng += dlng;

      poly.push({
        latitude: lat / 1e5,
        longitude: lng / 1e5,
      });
    }
    return poly;
  };

  const getDirectionsRoute = async (
    origin: Coordinate,
    destination: Coordinate,
    mode: 'driving' | 'walking' = 'walking'
  ): Promise<RouteResult> => {
    const cacheKey = `${mode}-${origin.latitude.toFixed(6)},${origin.longitude.toFixed(6)}-${destination.latitude.toFixed(6)},${destination.longitude.toFixed(6)}`;

    if (routeCache.has(cacheKey)) {
      console.log('Using cached route');
      // If cached, we don't have distance/duration numeric values cached here
      return { coordinates: routeCache.get(cacheKey)! };
    }

    if (apiCallCount >= MAX_API_CALLS_PER_SESSION) {
      console.warn('API call limit reached');
      return { coordinates: [origin, destination] };
    }

    try {
      const originStr = `${origin.latitude},${origin.longitude}`;
      const destinationStr = `${destination.latitude},${destination.longitude}`;

      const url = `https://maps.googleapis.com/maps/api/directions/json?origin=${originStr}&destination=${destinationStr}&mode=${mode}&key=${GOOGLE_MAPS_API_KEY}`;

      console.log(`Making API call ${apiCallCount + 1}/${MAX_API_CALLS_PER_SESSION}`);
      const response = await fetch(url);
      const data = await response.json();

      if (data.status === 'OK' && data.routes.length > 0) {
        const route = data.routes[0];
        const encodedPolyline = route.overview_polyline.points;
        const decodedRoute = decodePolyline(encodedPolyline);

        const leg = route.legs && route.legs.length > 0 ? route.legs[0] : null;
        const distanceText = leg?.distance?.text;
        const durationText = leg?.duration?.text;
        const distanceValue = leg?.distance?.value; // meters
        const durationValue = leg?.duration?.value; // seconds

        setRouteCache(prev => new Map(prev).set(cacheKey, decodedRoute));
        setApiCallCount(prev => prev + 1);

        console.log('Route fetched and cached successfully');
        return { coordinates: decodedRoute, distanceText, durationText, distanceValue, durationValue };
      } else {
        console.error('Directions API error:', data.status, data.error_message);

        if (data.status === 'ZERO_RESULTS') {
          console.warn('No route found between points - likely too far apart');
        }

        return { coordinates: [origin, destination] };
      }
    } catch (error) {
      console.error('Error fetching directions:', error);
      return { coordinates: [origin, destination] };
    }
  };

  const fetchCompleteRoute = async () => {
    if (stations.length < 2) return;

    setLoadingRoute(true);
    console.log('Fetching complete route for stations...');

    try {
      const allCoordinates: Coordinate[] = [];

      for (let i = 0; i < stations.length - 1; i++) {
        const origin = stations[i].coordinates;
        const destination = stations[i + 1].coordinates;

        const segmentResult = await getDirectionsRoute(origin, destination, 'driving');
        const segmentRoute = segmentResult.coordinates;

        if (i === 0) {
          allCoordinates.push(...segmentRoute);
        } else {
          allCoordinates.push(...segmentRoute.slice(1));
        }

        await new Promise(resolve => setTimeout(resolve, 100));
      }

      setStationsRoutePolyline(allCoordinates);
      console.log(`Complete route fetched: ${allCoordinates.length} points`);

      if (mapRef.current && allCoordinates.length > 0) {
        mapRef.current.fitToCoordinates(allCoordinates, {
          edgePadding: { top: 100, right: 50, bottom: 100, left: 50 },
          animated: true,
        });
      }
    } catch (error) {
      console.error('Error fetching complete route:', error);
      setStationsRoutePolyline(stations.map(s => s.coordinates));
    } finally {
      setLoadingRoute(false);
    }
  };

  const handleLocateStation = async () => {
    if (!userLocation || stations.length === 0) {
      Alert.alert('Error', 'Please select a route and enable location');
      return;
    }

    setLoading(true);

    try {
      let nearestStation: Station | null = null;
      let minDistance = Infinity;

      console.log('Finding nearest station from:', userLocation);

      for (const station of stations) {
        const distance = getDistance(userLocation, station.coordinates);

        if (distance < minDistance) {
          minDistance = distance;
          nearestStation = station;
        }
      }

      if (nearestStation) {
        const {
          coordinates,
          name
        } = nearestStation;

        console.log('Nearest station found:', name, coordinates);

        // get Directions route once (polyline + API distance/duration)
        const routeResult = await getDirectionsRoute(
          userLocation,
          coordinates,
          'walking'
        );

        setUserToStationRoute(routeResult.coordinates ?? [userLocation, coordinates]);

        // Fit map
        mapRef.current?.fitToCoordinates(
          [userLocation, coordinates],
          {
            edgePadding: { top: 150, right: 50, bottom: 150, left: 50 },
            animated: true,
          }
        );

        console.log(`API Calls: ${apiCallCount}/${MAX_API_CALLS_PER_SESSION}`);

        // Store station coords for live updates (straight-line)
        setNearestStationCoords(coordinates);

        // Store initial nearestStationInfo - include numeric values if available
        setNearestStationInfo({
          name,
          distance: typeof routeResult.distanceValue === 'number' ? routeResult.distanceValue : minDistance,
          distanceText: routeResult.distanceText,
          durationText: routeResult.durationText,
          distanceValue: routeResult.distanceValue,
          durationValue: routeResult.durationValue
        });

        // Ensure overlay visible
        fadeOverlayIn();

        // Show station modal (you currently show it; keep behavior)
        setShowStationModal(true);
      }
    } catch (error) {
      console.error('Error locating station:', error);
      Alert.alert('Error', 'Failed to find nearest station');
    } finally {
      setLoading(false);
    }
  };

  const handleRouteSelect = (route: Route) => {
    setSelectedRoute(route);
    setDropdownVisible(false);
    setUserToStationRoute(null);
    // clear any previous nearest station navigation state
    setNearestStationInfo(null);
    setNearestStationCoords(null);
    // overlay will hide when no nearestStationInfo
    overlayOpacity.setValue(0);
  };

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="dark-content" backgroundColor="transparent" translucent />

      <MapView
        ref={mapRef}
        style={styles.map}
        initialRegion={{
          latitude: 14.6507,
          longitude: 121.0494,
          latitudeDelta: 0.0922,
          longitudeDelta: 0.0421,
        }}
        showsUserLocation={true}
      >
        {stationsRoutePolyline.length > 0 && selectedRoute && (
          <Polyline
            coordinates={stationsRoutePolyline}
            strokeColor={selectedRoute.color}
            strokeWidth={4}
          />
        )}

        {userToStationRoute && (
          <Polyline
            coordinates={userToStationRoute}
            strokeColor="#4285F4"
            strokeWidth={5}
          />
        )}

        {userLocation && (
          <Marker
            coordinate={userLocation}
            title={usingTestLocation ? "Test Location (Manila)" : "Your Location"}
          >
            <View style={[styles.userMarker, usingTestLocation && styles.testLocationMarker]}>
              <View style={styles.userMarkerInner} />
            </View>
          </Marker>
        )}

        {stations.map(station => (
          <Marker
            key={station.id}
            coordinate={station.coordinates}
            title={station.name}
            description={`Order: ${station.order}`}
          >
            <View style={[styles.stationMarker, { backgroundColor: selectedRoute?.color || '#9B59B6' }]}>
              <Text style={styles.stationMarkerText}>{station.order}</Text>
            </View>
          </Marker>
        ))}

        {activeBuses.map(bus => (
          <Marker
            key={bus.id}
            coordinate={bus.currentLocation}
            title={`Bus ${bus.id}`}
          >
            <View style={styles.busMarker}>
              <Text style={styles.busMarkerText}>🚌</Text>
            </View>
          </Marker>
        ))}
      </MapView>

      {/* Floating navigation info on the map (top center) */}
      {nearestStationInfo && (
        <Animated.View style={[styles.navigationInfoBox, { opacity: overlayOpacity }]} pointerEvents="box-none">
          <Image
            source={require('../../assets/images/RUTA PH Images/Walking.png')}
            style={styles.modalWalkingIcon}
          />
          <View>
            <Text style={styles.navigationInfoText}>
              {nearestStationInfo.durationText ?? `${Math.max(1, Math.round((nearestStationInfo.distance ?? 0) / 80))} min`}
              {'  •  '}
              {nearestStationInfo.distanceText ?? `${((nearestStationInfo.distance ?? 0) / 1000).toFixed(2)} km`}
            </Text>
          </View>
        </Animated.View>
      )}

      {/* Nearest Station Modal */}
      <Modal
        visible={showStationModal}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setShowStationModal(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <TouchableOpacity
              style={styles.modalCloseButton}
              onPress={() => setShowStationModal(false)}
            >
              <Text style={styles.modalCloseText}>✕</Text>
            </TouchableOpacity>

            <Text style={styles.modalTitle}>The nearest station to you is...</Text>

            <Text style={styles.modalStationName}>{nearestStationInfo?.name}</Text>

            <View style={styles.modalDistanceContainer}>
              <Image
                source={require('../../assets/images/RUTA PH Images/Walking.png')}
                style={styles.modalWalkingIcon}
              />
              <View>
                <Text style={styles.modalDistanceLabel}>Distance</Text>
                <Text style={styles.modalDistanceValue}>
                  {nearestStationInfo?.distance ? Math.round(nearestStationInfo.distance) : 0} meters away
                </Text>
              </View>
            </View>
          </View>
        </View>
      </Modal>

      {loadingRoute && (
        <View style={styles.loadingRouteIndicator}>
          <ActivityIndicator color="#9B59B6" size="small" />
          <Text style={styles.loadingRouteText}>Loading route...</Text>
        </View>
      )}

      {usingTestLocation && (
        <View style={styles.testLocationBadge}>
          <Text style={styles.testLocationText}>Test Location Active</Text>
        </View>
      )}

      <View style={styles.topOverlay}>
        <View style={styles.dropdownContainer}>
          <TouchableOpacity
            style={styles.dropdownButton}
            onPress={() => setDropdownVisible(!dropdownVisible)}
          >
            <Text style={styles.dropdownButtonText}>
              {selectedRoute?.name || 'Select Route'}
            </Text>
            <Text style={styles.dropdownArrow}>{dropdownVisible ? '▲' : '▼'}</Text>
          </TouchableOpacity>

          {dropdownVisible && (
            <ScrollView style={styles.dropdownMenu} scrollEnabled={false}>
              {routes.map((route, index) => (
                <TouchableOpacity
                  key={route.id}
                  style={[
                    styles.dropdownItem,
                    selectedRoute?.id === route.id && styles.dropdownItemActive,
                    index === routes.length - 1 && styles.dropdownItemLast
                  ]}
                  onPress={() => handleRouteSelect(route)}
                >
                  <Text style={[
                    styles.dropdownItemText,
                    selectedRoute?.id === route.id && styles.dropdownItemTextActive
                  ]}>
                    {route.name}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          )}
        </View>
      </View>

      <TouchableOpacity
        style={styles.testLocationButton}
        onPress={toggleTestLocation}
        activeOpacity={0.8}
      >
        <Text style={styles.testLocationButtonText}>
          {usingTestLocation ? 'Real' : 'Test'}
        </Text>
      </TouchableOpacity>

      <View style={styles.bottomOverlay}>
        <View style={styles.floatingButtonContainer}>
          <TouchableOpacity style={styles.floatingButton} activeOpacity={0.8}>
            <Image
              source={require('../../assets/images/RUTA PH Images/Home_ICON.png')}
              style={styles.buttonIcon}
            />
            <Text style={styles.buttonLabel}>Home</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.floatingButton, styles.centerButton]}
            onPress={handleLocateStation}
            disabled={loading}
            activeOpacity={0.8}
          >
            {loading ? (
              <ActivityIndicator color="#FFFFFF" size="small" />
            ) : (
              <>
                <Image
                  source={require('../../assets/images/RUTA PH Images/Pin_ICON.png')}
                  style={styles.buttonIcon}
                />
                <Text style={styles.buttonLabel}>Locate Station</Text>
              </>
            )}
          </TouchableOpacity>

          <TouchableOpacity style={styles.floatingButton} activeOpacity={0.8}>
            <Image
              source={require('../../assets/images/RUTA PH Images/Profile_ICON.png')}
              style={styles.buttonIcon}
            />
            <Text style={styles.buttonLabel}>Profile</Text>
          </TouchableOpacity>
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#000000',
  },
  map: {
    ...StyleSheet.absoluteFillObject,
  },
  loadingRouteIndicator: {
    position: 'absolute',
    top: 100,
    alignSelf: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.95)',
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 20,
    flexDirection: 'row',
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 5,
  },
  loadingRouteText: {
    marginLeft: 10,
    fontSize: 14,
    color: '#1E1E1E',
    fontWeight: '600',
  },
  testLocationBadge: {
    position: 'absolute',
    top: 80,
    alignSelf: 'center',
    backgroundColor: 'rgba(251, 191, 36, 0.95)',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 5,
  },
  testLocationText: {
    fontSize: 13,
    color: '#1E1E1E',
    fontWeight: '700',
  },
  testLocationButton: {
    position: 'absolute',
    top: 80,
    right: 16,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 20,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 5,
    zIndex: 99,
  },
  testLocationButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#1E1E1E',
  },
  topOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 100,
    pointerEvents: 'box-none',
  },
  dropdownContainer: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    zIndex: 100,
    pointerEvents: 'auto',
  },
  dropdownButton: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 8,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#1E1E1E',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 4,
    elevation: 5,
  },
  dropdownButtonText: {
    fontSize: 16,
    fontWeight: '600',
    color: '#1E1E1E',
  },
  dropdownArrow: {
    fontSize: 12,
    color: '#1E1E1E',
  },
  dropdownMenu: {
    marginTop: 8,
    marginHorizontal: 0,
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#E4E2DD',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
    elevation: 10,
    zIndex: 1000,
  },
  dropdownItem: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#E4E2DD',
  },
  dropdownItemLast: {
    borderBottomWidth: 0,
  },
  dropdownItemActive: {
    backgroundColor: '#F0E5FF',
  },
  dropdownItemText: {
    fontSize: 16,
    color: '#666666',
  },
  dropdownItemTextActive: {
    color: '#1E1E1E',
    fontWeight: '600',
  },
  bottomOverlay: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 10,
  },
  floatingButtonContainer: {
    flexDirection: 'row',
    backgroundColor: '#1E1E1E',
    paddingVertical: 16,
    paddingHorizontal: 16,
    justifyContent: 'space-around',
    alignItems: 'center',
    marginHorizontal: 16,
    marginBottom: 16,
    borderRadius: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 8,
  },
  floatingButton: {
    alignItems: 'center',
    justifyContent: 'center',
    flex: 1,
    paddingVertical: 8,
  },
  centerButton: {
    paddingHorizontal: 12,
  },
  buttonIcon: {
    width: 28,
    height: 28,
    marginBottom: 6,
    resizeMode: 'contain',
  },
  buttonLabel: {
    fontSize: 12,
    color: '#FFFFFF',
    fontWeight: '600',
  },
  userMarker: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(66, 133, 244, 0.3)',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  testLocationMarker: {
    backgroundColor: 'rgba(251, 191, 36, 0.3)',
    borderColor: '#FCD34D',
  },
  userMarkerInner: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#4285F4',
  },
  stationMarker: {
    width: 30,
    height: 30,
    borderRadius: 15,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  stationMarkerText: {
    color: '#FFFFFF',
    fontWeight: 'bold',
    fontSize: 12,
  },
  busMarker: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#3B5BDB',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  busMarkerText: {
    fontSize: 20,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 20,
  },
  modalContent: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 24,
    width: '100%',
    maxWidth: 400,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 8,
  },
  modalCloseButton: {
    position: 'absolute',
    top: 16,
    right: 16,
    width: 32,
    height: 32,
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 1,
  },
  modalCloseText: {
    fontSize: 24,
    color: '#9CA3AF',
    fontWeight: '300',
  },
  modalTitle: {
    fontSize: 16,
    color: '#6B7280',
    marginBottom: 12,
    fontWeight: '400',
  },
  modalStationName: {
    fontSize: 24,
    color: '#1E1E1E',
    fontWeight: '700',
    marginBottom: 24,
    lineHeight: 32,
  },
  modalDistanceContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F9FAFB',
    padding: 16,
    borderRadius: 12,
  },
  modalWalkingIcon: {
    width: 32,
    height: 32,
    marginRight: 16,
    resizeMode: 'contain',
  },
  modalDistanceLabel: {
    fontSize: 12,
    color: '#9CA3AF',
    marginBottom: 4,
    fontWeight: '400',
  },
  modalDistanceValue: {
    fontSize: 16,
    color: '#1E1E1E',
    fontWeight: '600',
  },
  navigationInfoBox: {
    position: 'absolute',
    top: 140,
    alignSelf: 'center',
    backgroundColor: 'white',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 20,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 5,
    zIndex: 999,
    flexDirection: 'row',
    alignItems: 'center',
  },
  navigationInfoText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#1E1E1E',
  },
});
